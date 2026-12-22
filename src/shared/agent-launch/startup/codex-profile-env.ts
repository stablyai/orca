import { ENV_VALUE_FLAGS } from '../../shell/launch/command-environment'

export type CodexCommandWord = { text: string; expanded: boolean; raw?: string }

export function readCodexEnvOptions(
  words: readonly CodexCommandWord[],
  head: number,
  inherited: {
    home: string | null | undefined
    codexHome: string | null | undefined
    cwdChanged: boolean
  }
): typeof inherited & { head: number } {
  let { home, codexHome, cwdChanged } = inherited
  while (words[head]?.text.startsWith('-')) {
    const { text, expanded } = words[head++]
    if (text === '--') {
      break
    }
    if (text === '-' || text === '--ignore-environment' || /^-[iv]*i[iv]*$/.test(text)) {
      home = null
      codexHome = ''
      continue
    }
    if (text === '-v' || text === '--debug') {
      continue
    }
    const flag = text.startsWith('--') ? text.split('=', 1)[0] : text.slice(0, 2)
    if (!ENV_VALUE_FLAGS.has(flag) && flag !== '-a' && flag !== '--argv0') {
      // shortcut: complex env options such as -S need their own argument parser, add it when those launches are supported.
      head = words.length
      break
    }
    const inline = text.slice(flag.length)
    const value = inline
      ? { text: flag.startsWith('--') ? inline.slice(1) : inline, expanded }
      : words[head++]
    if (flag === '-C' || flag === '--chdir') {
      cwdChanged = true
    } else if (flag === '-u' || flag === '--unset') {
      if (value?.expanded || value?.text === 'HOME') {
        home = null
      }
      if (value?.expanded || value?.text === 'CODEX_HOME') {
        codexHome = value.expanded ? null : ''
      }
    }
  }
  return { head, home, codexHome, cwdChanged }
}
