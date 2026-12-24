import {
  CLAUDE_SETUP_TOKEN_LABEL_MAX_LENGTH,
  CLAUDE_SETUP_TOKEN_MAX_LENGTH
} from '../../shared/agent-accounts/claude/claude-setup-token'
import type { ClaudeRateLimitAccountsState } from '../../shared/agent-accounts/managed-account-types'
import { CLAUDE_SETUP_TOKEN_RUNTIME_CAPABILITY } from '../../shared/remote-runtime/protocol/account-runtime-capabilities'
import { readApiKeyFromStdin } from '../arguments/stdin-api-key'
import type { HandlerContext } from '../dispatch/dispatch'
import { printResult } from '../output/command-result-output'
import { RuntimeClientError } from '../runtime/connection/types'
import { formatAccountsBlock } from './account-list-format'
import { assertAccountCapability } from './account-runtime-capability'
import { getWslAccountTarget } from './account-wsl-location'

export async function addClaudeSetupTokenAccount(ctx: HandlerContext): Promise<void> {
  const label = ctx.flags.get('label')
  if (
    typeof label !== 'string' ||
    !label.trim() ||
    label.trim().length > CLAUDE_SETUP_TOKEN_LABEL_MAX_LENGTH
  ) {
    throw new RuntimeClientError(
      'invalid_argument',
      `--token-stdin needs --label <name> (up to ${CLAUDE_SETUP_TOKEN_LABEL_MAX_LENGTH} characters), because a setup token does not say whose it is.`
    )
  }
  if (getWslAccountTarget(ctx.cwd)) {
    throw new RuntimeClientError(
      'invalid_argument',
      'Claude setup-token accounts are not supported for WSL. Run the command from a Windows folder, or on an Orca runtime inside the distro.'
    )
  }
  await assertAccountCapability(ctx, CLAUDE_SETUP_TOKEN_RUNTIME_CAPABILITY)
  const token = await readApiKeyFromStdin({
    name: 'a Claude setup token',
    pipeExample: '`pbpaste | orca account add --token-stdin --label work`',
    maxLength: CLAUDE_SETUP_TOKEN_MAX_LENGTH
  })
  const result = await ctx.client.call<ClaudeRateLimitAccountsState>(
    'accounts.addClaudeSetupToken',
    { label: label.trim(), token }
  )
  printResult(result, ctx.json, (state) => formatAccountsBlock('Claude', state))
}
