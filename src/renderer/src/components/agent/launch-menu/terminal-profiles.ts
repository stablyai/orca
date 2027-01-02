import { useSyncExternalStore } from 'react'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import { getPairedWebClientEnvironmentId } from '@/app-shell/platform/paired-web-client-host'
import type { useAppStore } from '@/store/index'
import type { TuiAgent } from '../../../../../shared/agent-launch/catalog/tui-agent'
import { isTuiAgent } from '../../../../../shared/agent-launch/catalog/tui-agent-config'

export type TerminalProfile = {
  id: string
  name: string
  base: TuiAgent | null
  icon: string
  command: string
  args: string
  environment: string
  enabled: boolean
}

type State = Pick<
  ReturnType<typeof useAppStore.getState>,
  'activeOrcaProfileId' | 'runtimeEnvironments'
>

// Local UI preferences must not follow a different pairing, even when the server name is reused.
export function profileKey(state: State, environmentId: string | null): string | null {
  const id = environmentId ?? getPairedWebClientEnvironmentId(state)
  const host = id ? state.runtimeEnvironments.find((entry) => entry.id === id) : null
  if (id && !host) {
    return null
  }
  return `orca.terminal-agent-profiles.v1.${JSON.stringify([
    state.activeOrcaProfileId,
    id,
    host?.pairingRevision ?? host?.createdAt
  ])}`
}

export function parseEnvironment(text: string): Record<string, string> | null {
  const entries = new Map<string, string>()
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) {
      continue
    }
    const at = line.indexOf('=')
    const name = line.slice(0, at).trim()
    if (
      at < 1 ||
      !/^[a-zA-Z_][a-zA-Z_0-9]*$/.test(name) ||
      entries.has(name) ||
      line.includes('\0')
    ) {
      return null
    }
    entries.set(name, line.slice(at + 1))
  }
  return Object.fromEntries(entries)
}

export function validProfile(value: unknown): value is TerminalProfile {
  if (!value || typeof value !== 'object') {
    return false
  }
  const p = value
  return (
    'id' in p &&
    typeof p.id === 'string' &&
    !!p.id &&
    'name' in p &&
    typeof p.name === 'string' &&
    !!p.name.trim() &&
    'icon' in p &&
    typeof p.icon === 'string' &&
    'base' in p &&
    (p.base === null || isTuiAgent(p.base)) &&
    'enabled' in p &&
    typeof p.enabled === 'boolean' &&
    'command' in p &&
    typeof p.command === 'string' &&
    !!p.command.trim() &&
    'args' in p &&
    typeof p.args === 'string' &&
    !/[\r\n\0]/.test(p.command + p.args) &&
    'environment' in p &&
    typeof p.environment === 'string' &&
    parseEnvironment(p.environment) !== null
  )
}

function read(key: string | null): string | null {
  try {
    return key && localStorage.getItem(key)
  } catch {
    return null
  }
}
function subscribe(update: () => void): () => void {
  window.addEventListener('storage', update)
  window.addEventListener('orca:agent-profiles', update)
  return () => {
    window.removeEventListener('storage', update)
    window.removeEventListener('orca:agent-profiles', update)
  }
}

export function decodeProfiles(raw: string | null): TerminalProfile[] {
  if (!raw) {
    return []
  }
  try {
    const list: unknown = JSON.parse(raw)
    return Array.isArray(list) ? list.filter(validProfile) : []
  } catch {
    return []
  }
}

export function useTerminalProfiles(environmentId: string | null) {
  const key = useAppStoreFields(['activeOrcaProfileId', 'runtimeEnvironments'], (state) =>
    profileKey(state, environmentId)
  )
  const raw = useSyncExternalStore(
    subscribe,
    () => read(key),
    () => null
  )
  const profiles = decodeProfiles(raw)
  function save(next: TerminalProfile[]): boolean {
    if (!key || read(key) !== raw || !next.every(validProfile)) {
      return false
    }
    try {
      localStorage.setItem(key, JSON.stringify(next))
      window.dispatchEvent(new Event('orca:agent-profiles'))
      return true
    } catch {
      return false
    }
  }
  return { key, profiles, save }
}
