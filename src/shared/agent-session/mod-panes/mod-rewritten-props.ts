import {
  isToolCallBlock,
  type NativeChatBlock,
  type NativeChatToolResultBlock
} from '../../native-chat/native-chat-types'

type Props = Record<string, unknown>

/** What mods changed of the props Orca sent. The rest is left out, so a row that moves on before
 *  its next answer shows its own new values rather than the ones last sent. */
export function modRewrittenProps(sent: Props, answered: Props | undefined): Props {
  return Object.fromEntries(
    Object.entries(answered ?? {}).filter(
      ([name, value]) => JSON.stringify(value) !== JSON.stringify(sent[name])
    )
  )
}

/** The output mods read. The journal keeps no structured record of a finished call; a failed call's
 *  is its text, and a command's is its text under `stdout`. */
export function modToolOutput(
  tool: string,
  result: NativeChatToolResultBlock | undefined,
  failed: boolean
): { output?: unknown } {
  if (!result || (!failed && tool !== 'Bash')) {
    return {}
  }
  return {
    output: failed ? result.output : { stdout: result.output, stderr: '', interrupted: false }
  }
}

function outputText(output: unknown): string | null {
  if (typeof output === 'string') {
    return output
  }
  if (typeof output !== 'object' || output === null || !('stdout' in output)) {
    return null
  }
  return [output.stdout, 'stderr' in output ? output.stderr : '']
    .filter((part) => typeof part === 'string' && part !== '')
    .join('\n')
}

export function modRewrittenCall<Block extends NativeChatBlock>(
  block: Block,
  rewritten: Props | null
): Block {
  return rewritten && 'input' in rewritten && isToolCallBlock(block)
    ? { ...block, input: rewritten.input }
    : block
}

/** Without the way to the full original, which the mod's words stand in for. */
export function modRewrittenResult<Result extends NativeChatToolResultBlock | undefined>(
  result: Result,
  rewritten: Props | null
): Result {
  const output = result && rewritten ? outputText(rewritten.output) : null
  return output === null
    ? result
    : { ...result, output, editPatch: undefined, fullOutputItemId: undefined }
}
