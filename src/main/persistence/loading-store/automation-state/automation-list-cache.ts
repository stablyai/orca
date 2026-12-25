import type { Automation } from '../../../../shared/automations/automation-definition'
import type { AutomationListResult } from '../../../../shared/automations/ownership/automation-list-scope'
import type { AutomationListProjectionCache } from '../../scheduling-automations/automation-owner-projection'

const EMPTY_AUTOMATIONS: readonly Automation[] = []

/** The last automation list built for a reader, reused until a write may have changed it. */
export class AutomationListCache {
  private projection: AutomationListProjectionCache | null = null
  private automations: {
    source: readonly Automation[]
    snapshot: readonly Automation[]
    list: Automation[]
  } | null = null

  list(source: readonly Automation[] | undefined, compute: () => Automation[]): Automation[] {
    const raw = source ?? EMPTY_AUTOMATIONS
    const cached = this.automations
    if (
      cached &&
      cached.source === raw &&
      cached.snapshot.length === raw.length &&
      cached.snapshot.every((entry, index) => entry === raw[index])
    ) {
      return [...cached.list]
    }
    const list = compute()
    this.automations = { source: raw, snapshot: [...raw], list }
    return [...list]
  }

  read(
    project: (cache: AutomationListProjectionCache | null) => {
      result: AutomationListResult
      cache: AutomationListProjectionCache
    }
  ): AutomationListResult {
    const { result, cache } = project(this.projection)
    this.projection = cache
    return result
  }

  forget(): void {
    this.projection = null
    this.automations = null
  }
}
