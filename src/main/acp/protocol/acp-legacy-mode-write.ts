import type {
  PromptRequest,
  SessionConfigOption,
  SessionModeState,
  SetSessionConfigOptionResponse
} from '../generated/acp-protocol.generated'
import type { AcpSessionStarted } from './acp-session-setup'

// Marks the option Orca derives from a legacy `modes` list; an agent's own mode option has no mark.
const LEGACY_MODE_META = { orcaLegacyMode: true }

function legacyModeOption(
  configId: string,
  modes: SessionModeState,
  currentValue: string
): SessionConfigOption {
  return {
    id: configId,
    name: 'Mode',
    category: 'mode',
    type: 'select',
    currentValue,
    _meta: LEGACY_MODE_META,
    options: modes.availableModes.map((mode) => ({
      value: mode.id,
      name: mode.name,
      ...(mode.description ? { description: mode.description } : {})
    }))
  }
}

/** The reply to a config write also becomes what later reads build on. */
export function rememberedAcpConfigOptions(
  started: AcpSessionStarted | undefined,
  received?: (response: SetSessionConfigOptionResponse) => void
): (response: SetSessionConfigOptionResponse) => void {
  return (response) => {
    if (started) {
      started.response.configOptions = response.configOptions
    }
    received?.(response)
  }
}

/** A mode this session lists only in its legacy `modes`: written through session/set_mode and
 *  answered as the config option the chat reads modes back from. Null for any other write. */
export async function writeAcpLegacyMode(
  connection: {
    setMode(
      modeId: string,
      meta?: PromptRequest['_meta'],
      timeoutMs?: number | null
    ): Promise<unknown>
  },
  started: AcpSessionStarted | undefined,
  configId: string,
  value: boolean | string,
  meta?: PromptRequest['_meta'],
  timeoutMs: number | null = null
): Promise<SetSessionConfigOptionResponse | null> {
  const modes = started?.response.modes
  if (!started || !modes || typeof value !== 'string') {
    return null
  }
  const configOptions = started.response.configOptions ?? []
  if (
    configOptions.some((option) => option.id === configId) ||
    !modes.availableModes.some((mode) => mode.id === value)
  ) {
    return null
  }
  await connection.setMode(value, meta, timeoutMs)
  return {
    configOptions: [...configOptions, legacyModeOption(configId, modes, value)]
  }
}
