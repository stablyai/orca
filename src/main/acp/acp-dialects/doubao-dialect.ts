import type { AcpDialect } from './acp-dialect'

// Doubao's selector has no `category`, so Orca must use defaultId to find it. Its values are
// Doubao's own ids, so the reported mode maps back to Orca's modes without a special translation.
export const DOUBAO_ACP_DIALECT: AcpDialect = {
  permissionConfig: { category: '_permissions', defaultId: '_permissions' }
}
