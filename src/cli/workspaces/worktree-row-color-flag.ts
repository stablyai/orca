import {
  WORKSPACE_ROW_COLOR_PRESETS,
  parseWorkspaceRowColorInput
} from '../../shared/workspace/appearance/workspace-row-color'
import { WORKSPACE_ROW_COLOR_RUNTIME_CAPABILITY } from '../../shared/remote-runtime/protocol/worktree-runtime-capabilities'
import type { RuntimeStatus } from '../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { getPresentNonBlankStringFlag } from '../arguments/flags'
import type { RuntimeClient } from '../runtime/client'
import { RuntimeClientError } from '../runtime/connection/types'

/** `--color <preset|#hex|none>`: the row color to store, '' to clear, or undefined when absent. */
export function getOptionalRowColorFlag(flags: Map<string, string | boolean>): string | undefined {
  const input = getPresentNonBlankStringFlag(flags, 'color')
  if (input === undefined) {
    return undefined
  }
  const rowColor = parseWorkspaceRowColorInput(input)
  if (rowColor === null) {
    const presets = WORKSPACE_ROW_COLOR_PRESETS.map((preset) => preset.id).join(', ')
    throw new RuntimeClientError(
      'invalid_argument',
      `--color must be one of ${presets}, a hex color such as #14b8a6, or none. Nothing was changed.`
    )
  }
  return rowColor
}

/** Older hosts strip `rowColor` and still answer ok, so refuse before any change instead. */
export async function assertRowColorSupported(
  client: RuntimeClient,
  status?: RuntimeStatus
): Promise<void> {
  const capabilities = (status ?? (await client.call<RuntimeStatus>('status.get')).result)
    .capabilities
  if (!capabilities?.includes(WORKSPACE_ROW_COLOR_RUNTIME_CAPABILITY)) {
    throw new RuntimeClientError(
      'incompatible_runtime',
      'This Orca cannot store row colors. Update Orca on the computer that owns this workspace. Nothing was changed.'
    )
  }
}
