import type { PiAgentKind } from '../../../../shared/agent-launch/catalog/pi-agent-kind'
import { OMP_SIDE_CHAT_DIR_NAME } from '../../../../shared/agent-launch/side-chat/omp-side-chat-session'

// Same match as isOmpSideChatTranscriptPath, emitted as a literal into the generated source.
const SIDE_CHAT_SEGMENT = new RegExp(
  `[\\\\/]${OMP_SIDE_CHAT_DIR_NAME.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}[\\\\/]`,
  'i'
)

// OMP task sessions and Pi subagents load the same extension in-process with their own SessionManager.
export function getOmpSessionOwnerHandlerSourceLines(kind: PiAgentKind): string[] {
  return [
    '  // SessionManager survives reload/new/resume; task children own a different instance.',
    '  function sessionProvenance(ctx): { manager: unknown; id?: string; file?: string; parent?: string } | undefined {',
    '    const manager = ctx?.sessionManager',
    "    if (!manager || typeof manager !== 'object') return undefined",
    '    const id = typeof manager.getSessionId === "function" ? manager.getSessionId() : undefined',
    '    const file = typeof manager.getSessionFile === "function" ? manager.getSessionFile() : undefined',
    '    const header = typeof manager.getHeader === "function" ? manager.getHeader() : undefined',
    '    return { manager, id, file, parent: typeof header?.parentSession === "string" ? header.parentSession : undefined }',
    '  }',
    '',
    '  function ownsSessionStatus(ctx, event?, name?): boolean {',
    '    const omp = isOmpRuntime()',
    ...(kind === 'pi' ? [] : ['    if (!omp) return true']),
    '    if (omp && ctx?.agentKind === "sub") return false',
    '    const current = sessionProvenance(ctx)',
    '    if (!current) return true',
    '    // Child transcripts cannot become the pane resume root, even when their callbacks arrive first.',
    "    // A side chat is the pane's own root even though omp records its fork parent.",
    `    const sideChat = typeof current.file === "string" && ${SIDE_CHAT_SEGMENT}.test(current.file)`,
    '    if (omp && current.parent && !sideChat) return false',
    '    // Keep ownership through module reload and shutdown while child sessions drain.',
    "    const key = Symbol.for('orca.omp.status-session-owners')",
    '    let owners = Reflect.get(globalThis, key)',
    '    if (!(owners instanceof Map)) {',
    '      owners = new Map()',
    '      Reflect.set(globalThis, key, owners)',
    '    }',
    '    const pane = JSON.stringify([process.env.ORCA_PANE_KEY, process.env.ORCA_AGENT_LAUNCH_TOKEN])',
    '    const owner = owners.get(pane)',
    '    if (owner && owner.manager !== current.manager) {',
    '      if (omp) return false',
    '      // Only the lead runtime replaces its SessionManager for /new, /resume and /fork; Pi subagents start with reason startup.',
    '      const replaced = name === "session_start" && ["new", "resume", "fork"].includes(event?.reason)',
    '      if (!replaced && (current.id === undefined || current.id !== owner.id)) return false',
    '    }',
    '    owners.set(pane, current)',
    '    return true',
    '  }',
    '',
    '  function onStatus(name, handler): void {',
    '    pi.on(name, (event, ctx) => {',
    '      if (!ownsSessionStatus(ctx, event, name)) return',
    '      lifecycleState.ownsPane = true',
    '      return handler(event, ctx)',
    '    })',
    '  }',
    '',
    "  onStatus('session_start', () => {})",
    ''
  ]
}
