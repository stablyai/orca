import * as z from 'zod'
import { bindDeferredRpcOperation, defineRpcOperation } from '../../transport/rpc/rpc-operation'
import { rpcResultVariant } from '../../transport/rpc/rpc-operation-result-reader'

export const claudeResetGrantUse = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'accounts.use-claude-reset-grant',
    method: 'accounts.useClaudeResetGrant',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    // Call-site decoder owns outcome validation and localized error copy.
    read: rpcResultVariant('claude-reset-grant', z.unknown())
  })
)

export type MobileClaudeResetGrantRpcSender = Parameters<typeof claudeResetGrantUse.request>[0]
