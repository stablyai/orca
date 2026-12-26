/** Pi reports every ctx.ui.custom() screen as a prompt, including viewers a person opens over a
 *  busy turn. Only screens opened by a submitted slash command (/ps) are recognised here.
 *  `on` registers a Pi event handler in the including extension's scope. */
export function getPiPersonOpenedPromptSourceLines(on: string): string[] {
  return [
    '  let slashCommandSubmitted = false',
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
    '    slashCommandSubmitted = false',
    '    try {',
    "      if (typeof ctx?.ui?.onTerminalInput !== 'function') return",
    '      // Pi calls this before the editor handles the key, so Enter still sees the command.',
    '      stopPiInputWatch = ctx.ui.onTerminalInput((data) => {',
    "        slashCommandSubmitted = data === '\\r' && hasSlashDraft(ctx)",
    '      })',
    '    } catch {}',
    '  })',
    `  ${on}('session_shutdown', () => stopPiTerminalInputWatch())`,
    // A permission dialog opens from tool_call, which follows tool_execution_start. Pi runs an
    // extension command before its input hooks, so 'input' means the text was not one.
    "  for (const name of ['input', 'agent_start', 'turn_start', 'message_start', 'tool_execution_start', 'tool_execution_end']) {",
    `    ${on}(name, () => {`,
    '      slashCommandSubmitted = false',
    '    })',
    '  }',
    '  function takePersonOpenedPiPrompt(event, ctx) {',
    '    // One command explains one prompt; the next can be a question from the running tool.',
    '    const openedByCommand = slashCommandSubmitted',
    '    slashCommandSubmitted = false',
    "    return openedByCommand && event?.kind === 'custom' && !hasSlashDraft(ctx)",
    '  }',
    ''
  ]
}
