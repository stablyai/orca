import { createHash } from 'node:crypto'
import { normalize } from 'node:path'
import type { SshTarget } from '../../../shared/remote-runtime/ssh/ssh-types'
import type { SshConfigHost } from '../config/ssh-config-parser'
import {
  resolveWithSshG,
  runSshG,
  sshGArgsForHost,
  type SshResolvedConfig
} from '../config/ssh-g-config-resolution'
import { resolveEffectiveSshEndpoint } from '../connection/ssh-connect-config'
import {
  isIdentitiesOnlyInEffect,
  isImplicitDefaultIdentityList,
  resolveIdentityFilePaths
} from '../authentication/ssh-auth-resolution'
import { resolveSshConfigHomePath } from '../config/ssh-config-path-expansion'
import { resolveEffectiveProxy } from '../system-transport/ssh-proxy-command'
import { sshRouteKey, type SshRoute, type SshRouteTokenExpander } from './ssh-target-identity'
import { mayUserSshConfigClaimAlias } from '../config/ssh-config-alias-claim'
import {
  appendSshTargetDestinationArgs,
  isOpenSshConfigBackedTarget
} from '../system-transport/system-ssh-args'

export type SshConfigResolver = (alias: string) => Promise<SshResolvedConfig | null>

// Few enough to not stall an import behind a slow config, and to not spawn a burst of ssh processes.
const RESOLVE_CONCURRENCY = 4

export type SshRouteResolvers = {
  /** `ssh -G <alias>`: what the ssh2 transport merges with the target's stored fields. */
  config?: SshConfigResolver
  /** `ssh -G` with system ssh's own destination args, so OpenSSH applies its precedence. */
  systemRoute?: (
    target: SshTarget,
    options: { aliasClaimedByConfig?: false }
  ) => Promise<SshResolvedConfig | null>
  /** Whether the user's config still has a Host block for the alias; the connection asks the same. */
  aliasClaimed?: (alias: string) => boolean
}

// System ssh runs without -F, so neither does this; -G only prints the route system ssh would take.
async function resolveSystemSshRoute(
  target: SshTarget,
  options: { aliasClaimedByConfig?: false }
): Promise<SshResolvedConfig | null> {
  const args = ['-G']
  appendSshTargetDestinationArgs(args, target, options)
  return runSshG(args)
}

function resolvedRouteProxy(resolved: SshResolvedConfig): SshRoute['proxy'] | null {
  if (resolved.proxyCommand && resolved.proxyJump) {
    return null
  }
  if (resolved.proxyCommand) {
    return { kind: 'proxy-command', command: resolved.proxyCommand }
  }
  return resolved.proxyJump ? { kind: 'jump-host', jumpHost: resolved.proxyJump } : undefined
}

/** Route key ('' when unknown) plus the configured keys IdentitiesOnly limits the target to. */
type ResolvedSshRoute = { key: string; pinnedIdentity?: string }

// Gateways can pick the backend by the offered key, which only IdentitiesOnly makes deterministic.
function resolvePinnedIdentity(target: SshTarget, resolved: SshResolvedConfig): string | undefined {
  if (!isIdentitiesOnlyInEffect(target, resolved)) {
    return undefined
  }
  // ssh -G already expanded config paths; a manual target keeps its path as typed.
  const files = resolveIdentityFilePaths(target, resolved).map((file) =>
    normalize(resolveSshConfigHomePath(file))
  )
  if (files.length === 0 || isImplicitDefaultIdentityList(files)) {
    return undefined
  }
  // Windows paths are case-insensitive; normalize already unified separators.
  const pin = files.join('\u0000')
  return process.platform === 'win32' ? pin.toLowerCase() : pin
}

// `%n` is the destination system ssh is given.
function routeAlias(target: SshTarget): string {
  return target.configHost || target.host
}

function ssh2RouteKey(
  target: SshTarget,
  resolved: SshResolvedConfig,
  expander: SshRouteTokenExpander
): string {
  return sshRouteKey(
    {
      alias: routeAlias(target),
      ...resolveEffectiveSshEndpoint(target, resolved),
      proxy: resolveEffectiveProxy(target, resolved)
    },
    expander
  )
}

function systemSshRouteKey(target: SshTarget, system: SshResolvedConfig | null): string {
  const proxy = system ? resolvedRouteProxy(system) : null
  if (!system || proxy === null) {
    return ''
  }
  return sshRouteKey({
    alias: routeAlias(target),
    host: system.hostname,
    port: system.port,
    username: system.user ?? '',
    proxy
  })
}

async function resolveRoute(
  target: SshTarget,
  resolvers: SshRouteResolvers
): Promise<ResolvedSshRoute> {
  // The connection resolves the same alias; without that answer the route is unknown, not alias-equal.
  const resolved = await (resolvers.config ?? resolveWithSshG)(
    target.configHost || target.label
  ).catch(() => null)
  if (!resolved) {
    return { key: '' }
  }
  // An unclaimed alias makes system ssh restore the saved endpoint, as the connection does.
  const aliasClaimed = target.configHost
    ? (resolvers.aliasClaimed ?? mayUserSshConfigClaimAlias)(target.configHost)
    : true
  // A claimed config-backed target's system command is just the alias, which `resolved` already answers.
  // Reuse only when `ssh -G` read the config system ssh will: a divergent HOME adds -F.
  const sameConfigAsSystemSsh = !(
    await sshGArgsForHost(target.configHost || target.label)
  ).includes('-F')
  const system =
    Boolean(target.configHost) &&
    isOpenSshConfigBackedTarget(target) &&
    aliasClaimed &&
    sameConfigAsSystemSsh
      ? resolved
      : await (resolvers.systemRoute ?? resolveSystemSshRoute)(
          target,
          aliasClaimed ? {} : { aliasClaimedByConfig: false }
        ).catch(() => null)
  // A target may connect through ssh2 or system ssh, which order host and proxy differently, so both must agree.
  const key = systemSshRouteKey(target, system)
  return key && key === ssh2RouteKey(target, resolved, 'ssh2')
    ? { key, pinnedIdentity: resolvePinnedIdentity(target, resolved) }
    : { key: '' }
}

/** Routes for each target, in order, at most four `ssh -G` at once; key '' where the route is unknown. */
async function resolveSshRoutes(
  targets: readonly SshTarget[],
  resolvers: SshRouteResolvers = {}
): Promise<ResolvedSshRoute[]> {
  const routes: ResolvedSshRoute[] = []
  let next = 0
  const worker = async (): Promise<void> => {
    while (next < targets.length) {
      const index = next++
      routes[index] = await resolveRoute(targets[index]!, resolvers).catch(() => ({ key: '' }))
    }
  }
  await Promise.all(Array.from({ length: Math.min(RESOLVE_CONCURRENCY, targets.length) }, worker))
  return routes
}

/** One import run's view: its config and which new aliases another target already routes to. */
export type SshRouteSnapshot = {
  /** Config text, targets' routing fields and tombstones the snapshot was built from. */
  fingerprint: string
  configHosts: SshConfigHost[]
  /** New alias → label of the existing target with the same route. */
  duplicateOf: ReadonlyMap<string, string>
  builtAt: number
}

export function sshRouteSnapshotFingerprint(input: {
  configText: string
  targets: readonly SshTarget[]
  deletedAliases: readonly string[]
}): string {
  const routing = input.targets.map((target) => [
    target.id,
    target.source,
    target.configHost,
    target.label,
    target.host,
    target.port,
    target.username,
    target.identityFile,
    target.identityFiles,
    target.identitiesOnly,
    target.jumpHost,
    target.proxyCommand
  ])
  return createHash('sha256')
    .update(JSON.stringify([input.configText, routing, [...input.deletedAliases].sort()]))
    .digest('hex')
}

/** Insert candidates whose route an existing target already has, mapped to that target's label. */
export async function findSshRouteDuplicates(
  inserts: readonly { alias: string; candidate: SshTarget }[],
  existingTargets: readonly SshTarget[],
  resolvers?: SshRouteResolvers
): Promise<Map<string, string>> {
  const duplicates = new Map<string, string>()
  if (inserts.length === 0 || existingTargets.length === 0) {
    return duplicates
  }
  const routes = await resolveSshRoutes(
    // Resolve what would be inserted: a config target, which the connection resolves through ssh -G.
    [
      ...inserts.map(({ candidate }) => ({ ...candidate, source: 'ssh-config' as const })),
      ...existingTargets
    ],
    resolvers
  )
  type RouteLabels = {
    first: string
    unpinned?: string
    byPin: Map<string, string>
  }
  const existingByRoute = new Map<string, RouteLabels>()
  existingTargets.forEach((target, index) => {
    const { key, pinnedIdentity } = routes[inserts.length + index]!
    if (!key) {
      return
    }
    let labels = existingByRoute.get(key)
    if (!labels) {
      labels = { first: target.label, byPin: new Map() }
      existingByRoute.set(key, labels)
    }
    // The first unpinned target matches every pin, so later labels can never win.
    if (labels.unpinned !== undefined) {
      return
    }
    if (!pinnedIdentity) {
      labels.unpinned = target.label
    } else if (!labels.byPin.has(pinnedIdentity)) {
      labels.byPin.set(pinnedIdentity, target.label)
    }
  })
  inserts.forEach(({ alias }, index) => {
    const { key, pinnedIdentity } = routes[index]!
    const labels = existingByRoute.get(key)
    if (!labels) {
      return
    }
    const label = pinnedIdentity
      ? (labels.byPin.get(pinnedIdentity) ?? labels.unpinned)
      : labels.first
    if (label !== undefined) {
      duplicates.set(alias, label)
    }
  })
  return duplicates
}

/** Whether plain `ssh <configHost>` takes the same route as the saved target; false when unknown. */
export async function configHostReachesTarget(target: SshTarget): Promise<boolean> {
  if (!target.configHost) {
    return false
  }
  const [resolved, system, plain] = await Promise.all([
    resolveWithSshG(target.configHost),
    resolveSystemSshRoute(target, {}),
    resolveSystemSshRoute({ ...target, source: 'ssh-config' }, {})
  ])
  const key = systemSshRouteKey(target, plain)
  // The editor runs OpenSSH, so ssh2's quoting of proxy tokens can't make the same command another route.
  return (
    key !== '' &&
    key === systemSshRouteKey(target, system) &&
    resolved !== null &&
    key === ssh2RouteKey(target, resolved, 'openssh')
  )
}
