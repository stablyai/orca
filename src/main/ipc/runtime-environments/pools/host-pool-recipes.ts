// Pools' recipe steps on the host side: the same orca.yaml environment recipes a Cloud VM workspace
// runs, pairing (or re-pointing) the server each step returns. Installed into the runtime at startup.
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { ShellRecipeDriver } from '../../../environment-providers/shell-recipe-driver'
import { applyResumedRuntimePairing } from '../../../ephemeral-vm/runtime-resume-pairing'
import { getAppEnvironment } from '../../../../shared/app-lifecycle/app-environment'
import { parseOrcaYaml } from '../../../../shared/workspace-setup/orca-yaml'
import {
  addEnvironmentFromPairingCode,
  removeEnvironment
} from '../../../../shared/remote-runtime/host-store/runtime-environment-store'
import {
  EphemeralVmRecipeResultSchema,
  getEphemeralVmRecipeResultConnection,
  type EphemeralVmRecipeResult
} from '../../../../shared/remote-runtime/ephemeral-vm-recipes/ephemeral-vm-recipes'
import type { EphemeralVmRecipeContext } from '../../../../shared/remote-runtime/ephemeral-vm-recipes/ephemeral-vm-recipe-runner'
import {
  POOL_NO_CAPACITY_EXIT_CODE,
  type HostPool
} from '../../../../shared/orchestration/hosts/host-pool-contract'
import {
  PoolCapacityError,
  type HostPoolRecipePort
} from '../../../runtime/orchestration/hosts/pools/host-pool-recipe-port'

// Read per call, as the orchestration transport does: the desktop settles userData casing late.
const registryRoot = (): string => getAppEnvironment().getPath('userData')

type PoolRecipeRef = Pick<HostPool, 'name' | 'repoPath' | 'recipeId'>

/** The pool's recipe as the checkout's orca.yaml declares it now. */
async function recipeOf(pool: PoolRecipeRef) {
  const text = await readFile(join(pool.repoPath, 'orca.yaml'), 'utf8').catch(() => null)
  const recipe = (text === null ? null : parseOrcaYaml(text))?.environmentRecipes?.find(
    (candidate) => candidate.id === pool.recipeId
  )
  if (!recipe) {
    throw new Error(
      `Pool ${pool.name}: no environment recipe ${pool.recipeId} in ${pool.repoPath}/orca.yaml.`
    )
  }
  return recipe
}

// A script a recipe step names by relative path; its content is part of what the owner accepted.
const SCRIPT_TOKEN = /^[\w./-]+\.(?:sh|bash|py|js|mjs|cjs|ts)$/

/** The files under the checkout that the recipe's commands name, read now (missing ones skipped). */
async function referencedScripts(repoPath: string, recipe: unknown): Promise<string[]> {
  const tokens = new Set(
    JSON.stringify(recipe)
      .split(/[\s"'`;|&()]+/)
      .filter((token) => SCRIPT_TOKEN.test(token) && !token.split('/').includes('..'))
  )
  const files = await Promise.all(
    [...tokens].sort().map(async (token) => {
      const text = await readFile(join(repoPath, token.replace(/^\.\//, '')), 'utf8').catch(
        () => null
      )
      return text === null ? [] : [`${token}\n${text}`]
    })
  )
  return files.flat()
}

type PinnedRecipe = { recipe: Awaited<ReturnType<typeof recipeOf>>; fingerprint: string }

/**
 * The recipe read once, with a digest of what would run: the pool's repo and recipe ID, the recipe
 * as orca.yaml declares it, and the scripts its commands name in the checkout. The same object that
 * was hashed is what runs, so nothing can change between the check and the run.
 */
async function pinRecipe(pool: PoolRecipeRef): Promise<PinnedRecipe> {
  const recipe = await recipeOf(pool)
  const scripts = await referencedScripts(pool.repoPath, recipe)
  const fingerprint = createHash('sha256')
    .update(JSON.stringify([pool.repoPath, pool.recipeId, recipe, scripts]))
    .digest('hex')
  return { recipe, fingerprint }
}

/** Runs only the recipe the owner declared the pool with; an edited one needs pool-set again. */
async function driverFor(pool: HostPool): Promise<ShellRecipeDriver> {
  const pinned = await pinRecipe(pool)
  if (!pool.recipeFingerprint || pinned.fingerprint !== pool.recipeFingerprint) {
    throw new Error(
      `Pool ${pool.name}: its recipe or the scripts it runs changed since the pool was declared (or it was never pinned); run pool-set again to accept them.`
    )
  }
  return new ShellRecipeDriver(pinned.recipe, pool.repoPath)
}

function contextFor(pool: HostPool, instanceId: string): EphemeralVmRecipeContext {
  return {
    instanceId,
    recipeId: pool.recipeId,
    repoPath: pool.repoPath,
    workspaceName: `pool ${pool.name}`
  }
}

function recipeResultOf(value: unknown, pool: HostPool): EphemeralVmRecipeResult {
  const parsed = EphemeralVmRecipeResultSchema.safeParse(value)
  if (!parsed.success) {
    throw new Error(`Pool ${pool.name}: the member's saved recipe result is not readable.`)
  }
  return parsed.data
}

function pairingCodeOf(result: EphemeralVmRecipeResult, pool: HostPool): string {
  const connection = getEphemeralVmRecipeResultConnection(result)
  if (connection.type !== 'orca-server') {
    throw new Error(`Pool ${pool.name}: its recipe must return an orca-server pairing code.`)
  }
  return connection.pairingCode
}

// Long opaque runs (tokens, keys) are never copied out of a recipe's output.
const OPAQUE = /[A-Za-z0-9+/=_.-]{32,}/g

/**
 * A short, safe reason from the step's last stderr line, so "no capacity" and an expired
 * credential read apart: printable text only, opaque runs redacted, at most 160 characters.
 */
function why(step: { stderr: string; error?: string }): string {
  const line = step.stderr.trim().split('\n').at(-1) || step.error || 'no output'
  return line
    .replace(/[^\x20-\x7e]/g, '')
    .replace(OPAQUE, '[redacted]')
    .slice(0, 160)
}

function failure(
  pool: HostPool,
  verb: string,
  step: { exitCode?: number | null; stderr: string; error?: string }
) {
  return step.exitCode === POOL_NO_CAPACITY_EXIT_CODE
    ? new PoolCapacityError(`Pool ${pool.name}: no capacity: ${why(step)}`)
    : new Error(`Pool ${pool.name}: ${verb} failed (exit ${step.exitCode ?? '?'}): ${why(step)}`)
}

/** Retires the transport to a server whose pairing a resume re-pointed. */
export type PoolTransportInvalidation = (environmentId: string) => unknown

export function createHostPoolRecipes(
  invalidateTransport: PoolTransportInvalidation
): HostPoolRecipePort {
  return {
    async create(pool, instanceId) {
      const driver = await driverFor(pool)
      const start = await driver.runCreate({ context: contextFor(pool, instanceId) })
      if (!start.ok) {
        throw failure(pool, 'create', start)
      }
      try {
        const environment = await addEnvironmentFromPairingCode(registryRoot(), {
          name: `pool-${pool.name}-${instanceId.slice(-8)}`,
          pairingCode: pairingCodeOf(start.result, pool)
        })
        return { environmentId: environment.id, recipeResult: start.result }
      } catch (error) {
        await driver
          .runDestroy({ context: start.context, recipeResult: start.result })
          .catch(() => undefined)
        throw error
      }
    },
    async resume(pool, instanceId, environmentId, saved) {
      const recipeResult = recipeResultOf(saved, pool)
      const step = await (
        await driverFor(pool)
      ).runResume({
        context: contextFor(pool, instanceId),
        recipeResult
      })
      if (!step.ok) {
        throw failure(pool, 'resume', step)
      }
      if (step.skipped) {
        return recipeResult
      }
      await applyResumedRuntimePairing({
        userDataPath: registryRoot(),
        environmentId,
        pairingCode: pairingCodeOf(step.result, pool),
        invalidateTransport
      })
      return step.result
    },
    async suspend(pool, instanceId, saved) {
      const step = await (
        await driverFor(pool)
      ).runSuspend({
        context: contextFor(pool, instanceId),
        recipeResult: recipeResultOf(saved, pool)
      })
      if (!step.ok) {
        throw failure(pool, 'suspend', step)
      }
    },
    async destroy(pool, instanceId, environmentId, saved) {
      if (saved !== null && saved !== undefined) {
        const step = await (
          await driverFor(pool)
        ).runDestroy({
          context: contextFor(pool, instanceId),
          recipeResult: recipeResultOf(saved, pool)
        })
        if (!step.ok) {
          throw failure(pool, 'destroy', step)
        }
      }
      if (environmentId) {
        await removeEnvironment(registryRoot(), environmentId)
      }
    },
    async capacity(pool) {
      const step = await (await driverFor(pool)).runCapacity({ context: contextFor(pool, '') })
      if (!step.ok) {
        throw failure(pool, 'capacity', step)
      }
      return step.skipped ? null : step.stdout
    },
    recipeFingerprint: async (pool) => (await pinRecipe(pool)).fingerprint,
    isCapacityError: (error) => error instanceof PoolCapacityError
  }
}
