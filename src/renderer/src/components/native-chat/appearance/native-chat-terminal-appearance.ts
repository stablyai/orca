import type { CSSProperties } from 'react'
import { terminalChatSelectionMix } from '@/app-shell/appearance/chat-selection-mix'
import {
  CHAT_FAINT_MIX,
  CHAT_HINT_MIX_TOKEN,
  TERMINAL_CHAT_MUTED_MIX,
  terminalChatFocusRingMix,
  terminalChatHintMix
} from '@/app-shell/appearance/chat-hint-mix'
import { browserColorProbe } from '@/app-shell/appearance/plugin-theme-tokens'

type TerminalChatStyle = CSSProperties & Record<`--${string}`, string | number>

/** Raise `--chat-focus-ring` until an opaque ring clears 3:1 on the composer. */
export function applyTerminalChatFocusRing(
  style: TerminalChatStyle,
  surface: { foreground: string; background: string },
  mode: 'light' | 'dark',
  canvasMixPercent = 0
): void {
  const mix = terminalChatFocusRingMix(surface, mode, browserColorProbe, canvasMixPercent)
  style['--chat-focus-ring'] =
    `color-mix(in srgb, var(--chat-source-foreground) ${mix}%, var(--chat-canvas))`
  style['--ring'] = 'var(--chat-focus-ring)'
}

/** Chat surfaces in the terminal's colors; the app theme already paints them under Match Terminal. */
export function applyTerminalChatColors(
  style: TerminalChatStyle,
  input: {
    background: string
    foreground: string
    light: boolean
    font: string
    appMatchesTerminal: boolean
  }
): void {
  const { background, foreground, light, font, appMatchesTerminal } = input
  const mode = light ? 'light' : 'dark'
  const surface = { foreground, background }
  style.colorScheme = mode
  style['--chat-font-family'] = font
  if (!appMatchesTerminal) {
    // Ghost controls inherit a color, so remapping the token alone leaves the app's color in place.
    style.color = 'var(--foreground)'
    Object.assign(style, {
      '--background': 'var(--chat-canvas)',
      '--foreground': 'var(--chat-foreground-strong)',
      '--muted-foreground': 'var(--chat-source-muted-foreground)',
      '--accent': 'color-mix(in srgb, var(--chat-source-foreground) 9%, var(--chat-canvas))',
      '--muted': 'color-mix(in srgb, var(--chat-source-foreground) 7%, var(--chat-canvas))',
      '--popover': 'color-mix(in srgb, var(--chat-source-foreground) 4%, var(--chat-canvas))',
      '--popover-foreground': 'var(--chat-foreground-strong)',
      '--accent-foreground': 'var(--chat-foreground-strong)',
      '--border': 'color-mix(in srgb, var(--chat-source-foreground) 7%, var(--chat-canvas))',
      '--input': 'color-mix(in srgb, var(--chat-source-foreground) 7%, var(--chat-canvas))',
      '--card': 'color-mix(in srgb, var(--chat-source-foreground) 4%, var(--chat-canvas))',
      '--card-foreground': 'var(--chat-foreground-strong)',
      '--primary': 'var(--chat-foreground-strong)',
      '--primary-foreground': 'var(--chat-canvas)',
      '--secondary': 'var(--muted)',
      '--secondary-foreground': 'var(--chat-foreground-strong)',
      // Why: the terminal palette owns a matching chat, so a plugin theme's chat colors yield too.
      '--chat-user-message': 'initial',
      '--chat-bold-foreground': 'initial',
      '--chat-muted-foreground': 'initial',
      '--chat-inline-code': 'initial',
      '--chat-inline-code-foreground': 'initial',
      '--chat-inline-code-border': 'initial',
      '--chat-code-block': 'initial',
      '--chat-selection': 'initial',
      '--chat-selection-foreground': 'initial',
      '--text-link': 'initial',
      '--chat-source-background': background,
      '--chat-source-foreground': foreground,
      '--chat-source-muted-foreground': `color-mix(in srgb, var(--chat-source-foreground) ${TERMINAL_CHAT_MUTED_MIX}%, var(--chat-canvas))`,
      // Why only here: under the Match Terminal app theme the root already carries a checked mix.
      '--chat-selection-mix': `${terminalChatSelectionMix(surface, mode)}%`,
      [CHAT_HINT_MIX_TOKEN]: `${terminalChatHintMix(surface, mode)}%`
    })
  }
  Object.assign(style, {
    '--chat-canvas-mix': '0%',
    '--chat-faint-mix': `${CHAT_FAINT_MIX[mode]}%`,
    '--chat-user-mix': light ? '4%' : '7%',
    '--chat-user-border-mix': light ? '7%' : '6%',
    '--chat-code-mix': light ? '2%' : '3.5%',
    '--chat-code-base': light ? 'var(--chat-canvas)' : 'transparent',
    '--chat-inline-code-mix': light ? '4%' : '6%',
    '--chat-inline-code-base': light ? 'var(--chat-canvas)' : 'transparent',
    '--chat-inline-code-border-mix': light ? '9%' : '8%',
    '--chat-composer-mix': light ? '0%' : '4%',
    '--chat-composer-base': light ? 'var(--chat-canvas)' : 'transparent',
    '--chat-composer-border-mix': light ? '11%' : '9%',
    '--question-card-border-mix': light ? '14%' : '16%',
    '--question-option-border-mix': light ? '16%' : '12%'
  })
  // Fixed 44%/50% fails on Solarized; raise until an opaque ring clears 3:1.
  applyTerminalChatFocusRing(style, surface, mode)
}
