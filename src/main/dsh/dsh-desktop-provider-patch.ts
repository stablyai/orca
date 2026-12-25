import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { ScalarTag } from 'yaml'
import { BoundedMap } from '../../shared/collections/bounded-map'
import { readEnvironmentVariable } from '../../shared/shell/launch/environment-overlay'
import { isPlainRecord } from '../../shared/validation/plain-record'
import type { AcpAgentProgram } from '../acp/launch/acp-instructions'
import { agentModelCatalogInputStamp } from '../native-chat/agent-model-catalog/agent-model-catalog-input-stamp'
import { runAgentModelCatalogListing } from '../native-chat/agent-model-catalog/agent-model-catalog-probe-runner'
import {
  MAX_DSH_YAML_ALIASES,
  readPatchRows,
  resolveDshHomeForEnv,
  resolvePatchRow
} from './dsh-configured-model'
import { dshRouteCheck, PI_AI_ADAPTER, type DshRouteCheck } from './dsh-provider-route-schema'

/** The field is DSH's own marker, so its schema accepts an expression as it is. */
class DshExpression {
  constructor(readonly __jsExpr: string) {}
}

// DSH evaluates `!!js` values itself, so they must reach the patch still tagged.
const EXPRESSION_TAG: ScalarTag = {
  tag: 'tag:yaml.org,2002:js',
  resolve: (source) => new DshExpression(source),
  identify: (value) => value instanceof DshExpression,
  stringify: ({ value }) => JSON.stringify(value instanceof DshExpression ? value.__jsExpr : value)
}

const isDictionary = (value: unknown): value is Record<string, unknown> =>
  isPlainRecord(value) && !(value instanceof DshExpression)

function piAiProviders(
  rows: readonly unknown[]
): { config: Record<string, unknown>; providers: Record<string, unknown> } | undefined {
  const row = resolvePatchRow(rows, PI_AI_ADAPTER)
  const config = row.config ?? {}
  if (!row.matched || row.disabled !== 'enabled' || !isDictionary(config)) {
    return undefined
  }
  const providers = config.providers ?? {}
  return isDictionary(providers) ? { config, providers } : undefined
}

async function composeProviderPatch(
  desktop: readonly [string, unknown][],
  dumpConfig: () => Promise<string>,
  routeCheck: () => Promise<DshRouteCheck>
): Promise<string | undefined> {
  const dump = await dumpConfig()
  const { parse, stringify } = await import('yaml')
  const rows: unknown = parse(dump, {
    customTags: [EXPRESSION_TAG],
    logLevel: 'error',
    // Parse errors are logged, and pretty ones quote the configuration.
    prettyErrors: false,
    maxAliasCount: MAX_DSH_YAML_ALIASES
  })
  const effective = Array.isArray(rows) ? piAiProviders(rows) : undefined
  const missing = desktop.filter(
    ([route]) => effective && !Object.hasOwn(effective.providers, route)
  )
  if (!effective || missing.length === 0) {
    return undefined
  }
  const accepts = await routeCheck()
  const added = missing.filter(([route, profile]) => accepts(route, profile))
  if (added.length === 0) {
    return undefined
  }
  // A patch replaces the row's whole config, so it restates what ACP already has.
  const providers = { ...effective.providers, ...Object.fromEntries(added) }
  return stringify([{ id: PI_AI_ADAPTER, config: { ...effective.config, providers } }], {
    customTags: [EXPRESSION_TAG],
    // DSH's YAML reads a bare 2024-10-21 as a date.
    defaultStringType: 'QUOTE_DOUBLE'
  })
}

const composedPatches = new BoundedMap<string, Promise<string | undefined>>({ maxEntries: 8 })

async function desktopProviderPatch(
  program: AcpAgentProgram,
  acpArgs: readonly string[],
  env: Readonly<Record<string, string>>
): Promise<string | undefined> {
  const dshHome = resolveDshHomeForEnv(env)
  const homePatch = join(dshHome, 'cordis.patch.yml')
  const desktopPatch = join(dshHome, 'profiles', 'desktop', 'cordis.patch.yml')
  const [desktop, home] = await Promise.all(
    [desktopPatch, homePatch].map((path) => readPatchRows(path, [EXPRESSION_TAG]))
  )
  if (!desktop.ok || !home.ok) {
    return undefined
  }
  // DSH applies the home patch over every profile, Desktop's included.
  const configured = piAiProviders([...desktop.rows, ...home.rows])
  const providers = Object.entries(configured?.providers ?? {}).filter(([, value]) =>
    isDictionary(value)
  )
  if (providers.length === 0) {
    return undefined
  }
  const { command, prefixArgs, envToDelete } = program
  const acpProfile = join(dshHome, 'profiles', 'acp')
  const stamp = (configFiles: readonly string[]): Promise<string> =>
    agentModelCatalogInputStamp({
      command,
      prefixArgs,
      cwd: dshHome,
      // The dumps evaluate nothing, so a listing and a chat share them whatever else their env holds.
      env: { PATH: readEnvironmentVariable(env, 'PATH') },
      configFiles: [...configFiles, join(acpProfile, 'package.json')],
      inspectInstallPackage: true
    })
  const dump = (flag: string, site: string): Promise<string> =>
    runAgentModelCatalogListing(
      {
        command,
        args: [...prefixArgs, ...acpArgs, flag],
        cwd: dshHome,
        env: { ...env },
        envToDelete
      },
      { site }
    )
  const key = await stamp([desktopPatch, homePatch, join(acpProfile, 'cordis.patch.yml')])
  let patch = composedPatches.get(key)
  if (!patch) {
    patch = composeProviderPatch(
      providers,
      () => dump('--dump-config', 'dsh-config-dump'),
      async () =>
        dshRouteCheck(await stamp([]), () => dump('--dump-config-schema', 'dsh-schema-dump'))
    )
    composedPatches.set(key, patch)
    patch.catch(() => composedPatches.delete(key))
  }
  return patch
}

/** Arguments that give an ACP launch the DSH Desktop provider routes its profile lacks. */
export async function dshDesktopProviderArgs(
  folder: string,
  program: AcpAgentProgram | undefined,
  acpArgs: readonly string[],
  env: Readonly<Record<string, string>>
): Promise<string[]> {
  try {
    const patch = program && (await desktopProviderPatch(program, acpArgs, env))
    if (!patch) {
      return []
    }
    const path = join(folder, 'desktop-providers.patch.yml')
    await writeFile(path, patch, { mode: 0o600 })
    return ['--patch', path]
  } catch (error) {
    // Desktop's configuration must never stop an ACP profile that works without it.
    console.warn('[dsh] DSH Desktop providers were not added to the ACP launch:', error)
    return []
  }
}
