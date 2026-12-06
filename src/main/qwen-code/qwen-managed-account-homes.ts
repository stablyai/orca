import { isLegacyAgentSessionAccountHome } from '../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { normalizeRuntimePathForComparison } from '../../shared/file-access/cross-platform-path'
import { readAgentSessionRecordStore } from '../runtime/orchestration/addressing/session-lineage/structured-session-lineage'

const QWEN_CODE_PROVIDER = 'qwen-code'
const QWEN_HOME_VARIABLE = 'QWEN_HOME'

/** Orca-launched Qwen chats pin distinct `QWEN_HOME` roots; scan each for token shards and attribution. */
export function managedQwenAccountHomes(): string[] {
  try {
    const store = readAgentSessionRecordStore()
    if (!store) {
      return []
    }
    const paths = new Set<string>()
    for (const record of store.listRecords()) {
      if (record.provider !== QWEN_CODE_PROVIDER) {
        continue
      }
      const home = record.accountHome
      if (!isLegacyAgentSessionAccountHome(home) || home.variable !== QWEN_HOME_VARIABLE) {
        continue
      }
      const trimmed = home.path.trim()
      if (trimmed) {
        paths.add(trimmed)
      }
    }
    return [...paths].sort((left, right) =>
      normalizeRuntimePathForComparison(left).localeCompare(
        normalizeRuntimePathForComparison(right)
      )
    )
  } catch (error) {
    console.warn('[qwen-code] Could not read Orca-managed Qwen account homes:', error)
    return []
  }
}
