import type { AutomationListResult } from '../../../../shared/automations/ownership/automation-list-scope'
import type { AutomationListProjectionCache } from '../../scheduling-automations/automation-owner-projection'

/** The last automation list built for a reader, reused until a write may have changed it. */
export class AutomationListCache {
  private projection: AutomationListProjectionCache | null = null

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
  }
}
