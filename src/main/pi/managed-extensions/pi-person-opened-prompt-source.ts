/** Pi reports every ctx.ui.custom() screen as a prompt, including viewers a person opens with a
 *  slash command over a busy turn (/ps). Shortcut-opened screens are never reported, so a slash
 *  draft that left the editor with no agent step since is what tells a viewer from a question.
 *  `on` registers a Pi event handler in the including extension's scope. */
export function getPiPersonOpenedPromptSourceLines(on: string): string[] {
  return [
    '  let slashDraftAtLastInput = false',
    '  let stopPiInputWatch = null',
    '  function hasSlashDraft(ctx) {',
    '    try {',
    "      return ctx.ui.getEditorText().trimStart().startsWith('/')",
    '    } catch {',
    '      return false',
    '    }',
    '  }',
    '  function stopPiTerminalInputWatch() {',
    '    try {',
    '      stopPiInputWatch?.()',
    '    } catch {}',
    '    stopPiInputWatch = null',
    '  }',
    `  ${on}('session_start', (_event, ctx) => {`,
    '    stopPiTerminalInputWatch()',
    '    slashDraftAtLastInput = false',
    '    try {',
    "      if (typeof ctx?.ui?.onTerminalInput !== 'function') return",
    '      // Pi calls this before the editor handles the key, so Enter still sees the command.',
    '      stopPiInputWatch = ctx.ui.onTerminalInput(() => {',
    '        slashDraftAtLastInput = hasSlashDraft(ctx)',
    '      })',
    '    } catch {}',
    '  })',
    `  ${on}('session_shutdown', () => stopPiTerminalInputWatch())`,
    // A permission dialog opens from tool_call, which follows tool_execution_start.
    "  for (const name of ['agent_start', 'turn_start', 'message_start', 'tool_execution_start', 'tool_execution_end']) {",
    `    ${on}(name, () => {`,
    '      slashDraftAtLastInput = false',
    '    })',
    '  }',
    '  function isPersonOpenedPiPrompt(event, ctx) {',
    "    return event?.kind === 'custom' && slashDraftAtLastInput && !hasSlashDraft(ctx)",
    '  }',
    ''
  ]
}
