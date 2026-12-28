// One skill folder in a WSL distro must have one owner: Windows' receipt goes once the distro's host has its own.
import { lstat } from 'node:fs/promises'
import { dirname, posix } from 'node:path'
import { z } from 'zod'
import { parseWslUncPath } from '#shared/file-access/wsl-paths'
import type { WslHostsSetting } from '#shared/remote-runtime/wsl-hosts/wsl-hosts-setting'
import { isWslHostsSettingOn } from '#shared/remote-runtime/wsl-hosts/wsl-hosts-setting'
import { readWslHostDeployments } from '#shared/remote-runtime/host-store/runtime-environment-registry'
import { ManagedSkillInstallListSchema } from '#shared/skills/installation/skill-install-contract'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import { errorMessage } from '#shared/errors/error-message'
import { isFileMissing } from '#shared/errors/errno-code'
import { callRuntimeEnvironment } from '../../runtime/environments/requests/runtime-environment-transport-routing'
import { reconnectIdleStoppedWslHost } from '../../runtime/environments/managed-orcad/runtime-environment-managed-tunnel'
import { getRuntimeEnvironmentRegistryRoot } from '../../runtime/environments/catalog/runtime-environment-registry-root'
import { blockedWslDistroForPath } from '../../wsl/filesystem/wsl-path-blocked-distro'
import { WslSkillInstallFilesystem } from '../filesystem/skill-wsl-install-filesystem'
import {
  dropSkillReceipt,
  markSkillReceiptForHost,
  readHeldSkillReceipts,
  unmarkSkillReceipt,
  UnreadableSkillReceiptError,
  type HeldSkillReceipt
} from './held-skill-receipts'

const LIST_ANSWER_TIMEOUT_MS = 5_000
const PERSON_ANSWER_TIMEOUT_MS = 20_000
/** Installs this run is still sending; the host may not know them yet, so nothing settles them. */
const handoversUnderWay = new Set<string>()

const cancelReplySchema = lazyZodSchema(() => z.object({ cancelled: z.boolean() }))
const skillRootsSchema = lazyZodSchema(() =>
  z.object({ sources: z.array(z.object({ path: z.string(), sourceKind: z.string() })) })
)

export type WslHostSkillCall = (method: string, params: unknown) => Promise<unknown>

/** `host-lacks` alone allows Windows to go on managing the files. */
type HostVerdict = 'host-owns' | 'host-lacks' | 'unknown'

export function callWslHost(environmentId: string, personAsked: boolean): WslHostSkillCall {
  return async (method, params) => {
    if (personAsked) {
      await reconnectIdleStoppedWslHost(environmentId)
    }
    const response = await callRuntimeEnvironment(
      getRuntimeEnvironmentRegistryRoot(),
      environmentId,
      method,
      params,
      personAsked ? PERSON_ANSWER_TIMEOUT_MS : LIST_ANSWER_TIMEOUT_MS,
      undefined,
      undefined,
      // Neither boots a stopped distro; `wake` would.
      personAsked
        ? { personAsked: true }
        : { background: true, preparation: { wslStart: 'never', background: true } }
    )
    if (!response.ok) {
      throw new Error(response.error.message)
    }
    return response.result
  }
}

async function wslHostOfDistro(distro: string): Promise<string | null> {
  const { deployments, fileUnreadable } = await readWslHostDeployments(
    getRuntimeEnvironmentRegistryRoot()
  )
  if (fileUnreadable) {
    throw new Error('wsl-host-records-unreadable')
  }
  const host = deployments.find((entry) => entry.distro.toLowerCase() === distro.toLowerCase())
  return host?.environmentId ?? null
}

async function askHost(held: HeldSkillReceipt, call: WslHostSkillCall): Promise<HostVerdict> {
  if (held.operationId) {
    if (handoversUnderWay.has(held.operationId)) {
      return 'unknown'
    }
    // First: an install that outlived Orca could otherwise finish right after the host's "no".
    const reply = await call('skills.cancelInstall', { operationId: held.operationId })
    if (cancelReplySchema.parse(reply).cancelled) {
      return 'unknown'
    }
  }
  const installs = ManagedSkillInstallListSchema.parse(await call('skills.listManagedInstalls', {}))
  const install = installs.find(({ scope, name }) => scope === 'global' && name === held.name)
  if (!install) {
    return 'host-lacks'
  }
  if (install.state === 'missing') {
    // Hosts say "missing" for any failed read, so only a folder that is really gone counts.
    return (await isFolderGone(held)) ? 'host-lacks' : 'unknown'
  }
  // Another Linux user's home, or the same one spelled through a link: keep both and delete nothing.
  // By root, since a skill also linked from another agent's folder is listed under that one.
  const { sources } = skillRootsSchema.parse(
    await call('skills.discover', { refresh: true, sourceKinds: ['home'] })
  )
  const linuxPath = parseWslUncPath(held.receipt.canonicalPath)?.linuxPath
  const root = linuxPath ? posix.dirname(linuxPath) : null
  return sources.some(({ path, sourceKind }) => sourceKind === 'home' && path === root)
    ? 'host-owns'
    : 'unknown'
}

async function isFolderGone({ distro, receipt }: HeldSkillReceipt): Promise<boolean> {
  const path = receipt.canonicalPath
  // The host just answered, but its distro may have stopped since; both looks below would boot it.
  if (
    (await blockedWslDistroForPath(path, null, { leaseMs: 0 })) ||
    !(await lstat(path).then(() => false, isFileMissing))
  ) {
    return false
  }
  // The WSL share can falsely say "not found", so the distro has the last word.
  const inspections = await new WslSkillInstallFilesystem(distro, [dirname(path)]).inspectPaths([
    path
  ])
  return inspections.get(path)?.kind === 'missing'
}

export async function settleSkillReceipt(
  stateDirectory: string,
  held: HeldSkillReceipt,
  call: WslHostSkillCall
): Promise<HostVerdict> {
  const verdict = await askHost(held, call)
  if (verdict === 'host-owns') {
    await dropSkillReceipt(stateDirectory, held)
  } else if (verdict === 'host-lacks' && held.operationId) {
    await unmarkSkillReceipt(stateDirectory, held)
  }
  return verdict
}

/** One answer per method for a whole list of receipts. */
function onceEach(call: WslHostSkillCall): WslHostSkillCall {
  const answers = new Map<string, Promise<unknown>>()
  return (method, params) => {
    const answer = answers.get(method) ?? call(method, params)
    answers.set(method, answer)
    return answer
  }
}

/** Before the installed skills are listed. Asks only hosts that answer without being started. */
export async function settleSkillReceiptsWithHosts(
  stateDirectory: string,
  settings: WslHostsSetting
): Promise<void> {
  if (!isWslHostsSettingOn(settings)) {
    return
  }
  const held = await readHeldSkillReceipts(stateDirectory)
  await Promise.all(
    [...Map.groupBy(held, (entry) => entry.distro.toLowerCase()).values()].map(async (group) => {
      try {
        const environmentId = await wslHostOfDistro(group[0].distro)
        if (!environmentId || (await blockedWslDistroForPath(group[0].receipt.canonicalPath))) {
          return
        }
        const call = callWslHost(environmentId, false)
        const shared = onceEach(call)
        for (const entry of group) {
          // A marked one needs an answer from after its own cancel.
          await settleSkillReceipt(stateDirectory, entry, entry.operationId ? call : shared)
        }
      } catch (error) {
        console.warn('[skills] could not compare installs with the WSL host:', errorMessage(error))
      }
    })
  )
}

/** The files belong to the distro's host, or could; Windows' Remove left them alone. */
export class SkillKeptForWslHostError extends Error {
  constructor(
    readonly distro: string,
    readonly reason: 'host-owns' | 'stopped' | 'unknown',
    /** The install record Orca could not read, so the user can free, repair or delete it. */
    readonly unreadableRecord?: string
  ) {
    super(`skill-removal-kept-for-wsl-host-${reason}`)
    this.name = 'SkillKeptForWslHostError'
  }
}

/** Before a Remove from the Windows list: throws unless the distro's host surely doesn't have the skill. */
export async function assertWindowsOwnsWslSkill(
  stateDirectory: string,
  settings: WslHostsSetting,
  distro: string,
  name: string
): Promise<void> {
  const receipts = await readHeldSkillReceipts(stateDirectory, { unreadable: 'throw' }).catch(
    (error: unknown) => {
      console.warn('[skills] could not read the install records:', errorMessage(error))
      const path = error instanceof UnreadableSkillReceiptError ? error.path : undefined
      throw new SkillKeptForWslHostError(distro, 'unknown', path)
    }
  )
  const held = receipts.find(
    (entry) => entry.name === name && entry.distro.toLowerCase() === distro.toLowerCase()
  )
  if (!held) {
    return
  }
  let verdict: HostVerdict = 'unknown'
  try {
    const environmentId = isWslHostsSettingOn(settings) ? await wslHostOfDistro(distro) : null
    if (!environmentId) {
      // No host to ask: as before hosts existed, unless a handover was cut short.
      verdict = held.operationId ? 'unknown' : 'host-lacks'
    } else {
      const blocked = await blockedWslDistroForPath(held.receipt.canonicalPath)
      if (blocked?.state === 'stopped') {
        throw new SkillKeptForWslHostError(distro, 'stopped')
      }
      verdict = await settleSkillReceipt(stateDirectory, held, callWslHost(environmentId, true))
    }
  } catch (error) {
    if (error instanceof SkillKeptForWslHostError) {
      throw error
    }
    console.warn('[skills] could not ask the WSL host about a skill:', errorMessage(error))
  }
  if (verdict !== 'host-lacks') {
    throw new SkillKeptForWslHostError(distro, verdict)
  }
}

export type HostSkillSelection = {
  stateDirectory: string
  environmentId: string
  scope: 'global' | 'workspace'
  names: readonly string[]
}

/** Windows' receipts for these skills in the distro this environment is the host of. */
export async function heldReceiptsForHost(
  selection: HostSkillSelection
): Promise<HeldSkillReceipt[]> {
  const { stateDirectory, environmentId, scope, names } = selection
  const held = scope === 'global' ? await readHeldSkillReceipts(stateDirectory) : []
  const named = held.filter((entry) => names.includes(entry.name))
  if (named.length === 0) {
    return []
  }
  const { deployments } = await readWslHostDeployments(getRuntimeEnvironmentRegistryRoot())
  const host = deployments.find((entry) => entry.environmentId === environmentId)
  return named.filter((entry) => entry.distro.toLowerCase() === host?.distro.toLowerCase())
}

/** Marks Windows' receipts for these skills while the host installs them, then settles each. */
export async function installHandingOverSkillReceipts<T>(
  input: HostSkillSelection & { operationId: string },
  install: () => Promise<T>
): Promise<T> {
  const { stateDirectory, environmentId, operationId } = input
  const affected = await heldReceiptsForHost(input)
  if (affected.length === 0) {
    return install()
  }
  handoversUnderWay.add(operationId)
  try {
    for (const entry of affected) {
      await markSkillReceiptForHost(stateDirectory, entry, operationId)
    }
    return await install()
  } finally {
    handoversUnderWay.delete(operationId)
    const marked = (await readHeldSkillReceipts(stateDirectory)).filter(
      (entry) => entry.operationId === operationId
    )
    try {
      // The first failure ends it: a host that hangs would hold up the install for each skill.
      for (const entry of marked) {
        await settleSkillReceipt(stateDirectory, entry, callWslHost(environmentId, true))
      }
    } catch (error) {
      console.warn('[skills] a WSL host takeover waits for the next look:', errorMessage(error))
    }
  }
}
