import { getOptionalStringFlag, getRequiredStringFlag } from '../arguments/flags'
import type { HandlerContext } from '../dispatch/dispatch'
import { RuntimeClientError } from '../runtime/connection/types'
import { readSlackCardFile } from '../slack/slack-card-file'

export async function readReplyCard(
  flags: HandlerContext['flags'],
  cwd: string,
  stdin?: Parameters<typeof readSlackCardFile>[2]
) {
  if (!flags.has('card-file')) {
    return undefined
  }
  const has = (flag: string) => getOptionalStringFlag(flags, flag) !== undefined
  if (has('text') || flags.has('text-file') || has('file') || has('choice') || has('note')) {
    throw new RuntimeClientError(
      'invalid_argument',
      'Send the card in a reply of its own; put any words in its text blocks.'
    )
  }
  if (has('react')) {
    throw new RuntimeClientError(
      'invalid_argument',
      'Send the card in a reply of its own; use --react separately.'
    )
  }
  return readSlackCardFile(getRequiredStringFlag(flags, 'card-file'), cwd, stdin)
}
