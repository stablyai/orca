import { waitForPromiseWithSignal } from '../../../../shared/concurrency/abort-signal-reason'
import { normalizeExecutionHostId } from '../../../../shared/execution-host/execution-host'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import type { RuntimeStore } from '../../construction/runtime-store-contract'

export const JIRA_SETUP_TIMEOUT_MS = 24_000
export const JIRA_SETUP_LEASE_MS = 5_000

export class JiraSetupRefusal extends Error {
  constructor(
    readonly code: string,
    message: string
  ) {
    super(message)
  }
}

export function jiraDestinationChanged(): JiraSetupRefusal {
  return new JiraSetupRefusal(
    'jira_setup_destination_changed',
    'The Jira setup destination changed.'
  )
}

export class JiraSetupOwner {
  private readonly abort = new AbortController()
  private readonly deadline = performance.now() + JIRA_SETUP_TIMEOUT_MS
  private readonly timer = setTimeout(() => this.abort.abort(this.expired()), JIRA_SETUP_TIMEOUT_MS)
  readonly signal = this.abort.signal

  constructor(private readonly current: () => boolean) {}

  remaining(): number {
    this.signal.throwIfAborted()
    if (!this.current()) {
      throw jiraDestinationChanged()
    }
    const remaining = this.deadline - performance.now()
    if (remaining <= 0) {
      throw this.expired()
    }
    return Math.ceil(remaining)
  }

  async wait<T>(start: () => T | Promise<T>): Promise<T> {
    this.remaining()
    const value = await waitForPromiseWithSignal(Promise.resolve(start()), this.signal)
    this.remaining()
    return value
  }

  retire(): void {
    clearTimeout(this.timer)
    this.abort.abort(jiraDestinationChanged())
  }

  private expired(): JiraSetupRefusal {
    return new JiraSetupRefusal(
      'jira_setup_expired',
      'Confirming the Jira setup destination timed out.'
    )
  }
}

type SelectorSettings = Pick<GlobalSettings, 'activeRuntimeEnvironmentId'>

function selectedHost(settings: SelectorSettings | null) {
  if (!settings) {
    return null
  }
  const selected = settings.activeRuntimeEnvironmentId
  return selected == null
    ? 'local'
    : typeof selected === 'string' && selected.trim()
      ? normalizeExecutionHostId(`runtime:${selected.trim()}`)
      : null
}

type SelectorStore = Pick<RuntimeStore, 'onSettingsChanged'> & {
  getSettings: () => SelectorSettings
}
const selectors = new WeakMap<
  SelectorStore,
  { read: () => { tag: string; epoch: number } | null }
>()

export function readJiraSetupSelector(store: SelectorStore) {
  let authority = selectors.get(store)
  if (!authority) {
    if (!store.onSettingsChanged) {
      return null
    }
    let tag = selectedHost(store.getSettings())
    let epoch = 0
    const observe = (next: typeof tag) => {
      if (next !== tag) {
        tag = next
        epoch++
      }
    }
    store.onSettingsChanged((_updates, settings) => observe(selectedHost(settings)))
    authority = {
      read: () => {
        observe(selectedHost(store.getSettings()))
        return tag ? { tag, epoch } : null
      }
    }
    selectors.set(store, authority)
  }
  return authority.read()
}
