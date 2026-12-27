import type { AgentPermissionSettings } from '#shared/agent-launch/permissions/tui-agent-permission-choice'
import type { GlobalSettings } from '#shared/settings/global-settings-types'

type Permissions = AgentPermissionSettings &
  Pick<Partial<GlobalSettings>, 'nativeChatPermissionMode'>
type PermissionUpdate = Permissions &
  Partial<Pick<GlobalSettings, 'agentDefaultArgs' | 'agentDefaultEnv'>>
type Targets = ReadonlySet<string> | 'all'

export function permissionSnapshot(settings: Permissions): Permissions {
  return {
    agentPermissionDefault: settings.agentPermissionDefault,
    agentPermissionOverrides: { ...settings.agentPermissionOverrides },
    agentWorkerHonorAgentPermission: { ...settings.agentWorkerHonorAgentPermission },
    nativeChatPermissionMode: settings.nativeChatPermissionMode
  }
}

export function writesPermissions(updates: Permissions): boolean {
  return (
    'nativeChatPermissionMode' in updates ||
    'agentPermissionDefault' in updates ||
    'agentPermissionOverrides' in updates ||
    'agentWorkerHonorAgentPermission' in updates
  )
}

export function permissionWriteTargetsForSettingsUpdate(
  updates: PermissionUpdate,
  current: PermissionUpdate
): Targets {
  if ('agentPermissionDefault' in updates || 'nativeChatPermissionMode' in updates) {
    return 'all'
  }
  const agents = new Set(Object.keys(updates.agentWorkerHonorAgentPermission ?? {}))
  for (const key of ['agentPermissionOverrides', 'agentDefaultArgs', 'agentDefaultEnv'] as const) {
    if (!(key in updates)) {
      continue
    }
    const before = new Map(Object.entries(current[key] ?? {}))
    const after = new Map(Object.entries(updates[key] ?? {}))
    for (const agent of new Set([...before.keys(), ...after.keys()])) {
      if (JSON.stringify(before.get(agent)) !== JSON.stringify(after.get(agent))) {
        agents.add(agent)
      }
    }
  }
  return agents
}

export type PermissionWriteTicket = { ready?: Promise<unknown>; release: () => void }

// Register before any lazy import. Only callers outside the profile queue wait on tickets.
class PermissionWriteGate {
  private readonly pending = new Map<Promise<void>, Targets>()

  begin(targets: Targets): PermissionWriteTicket {
    const prior = [...this.pending].filter(
      ([, other]) =>
        targets === 'all' || other === 'all' || [...targets].some((agent) => other.has(agent))
    )
    const { promise, resolve } = Promise.withResolvers<void>()
    this.pending.set(promise, targets)
    return {
      ready: prior.length ? Promise.all(prior.map(([done]) => done)) : undefined,
      release: () => {
        this.pending.delete(promise)
        resolve()
      }
    }
  }

  async waitForAgentPermissionWrites(agent: string): Promise<boolean> {
    let timer: ReturnType<typeof setTimeout> | undefined
    const timeout = new Promise<false>((resolve) => {
      timer = setTimeout(() => resolve(false), 5000)
    })
    try {
      for (;;) {
        const writes = [...this.pending].filter(
          ([, targets]) => targets === 'all' || targets.has(agent)
        )
        if (!writes.length) {
          return true
        }
        if ((await Promise.race([timeout, Promise.all(writes.map(([done]) => done))])) === false) {
          return false
        }
      }
    } finally {
      clearTimeout(timer)
    }
  }
}

export class WorkerPermissionCommitState {
  committed?: Permissions
  inFlightPermissionMask?: Permissions
  authorityUncertain = false
  readonly gate = new PermissionWriteGate()

  confirm(snapshot: Permissions): void {
    this.committed = snapshot
    this.authorityUncertain = false
  }

  beginUpdate(
    updates: PermissionUpdate,
    current: PermissionUpdate
  ): PermissionWriteTicket | undefined {
    const targets = permissionWriteTargetsForSettingsUpdate(updates, current)
    return targets === 'all' || targets.size ? this.gate.begin(targets) : undefined
  }
}
