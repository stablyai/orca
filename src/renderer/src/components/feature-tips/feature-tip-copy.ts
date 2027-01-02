import type { FeatureTip, FeatureTipId } from '#shared/feature-education/feature-tips'
import type { Translate } from '@/i18n/use-translate'

const FEATURE_TIP_COPY: Record<
  FeatureTipId,
  {
    title: (t: Translate) => string
    description: (t: Translate) => string
    ctaLabel: (t: Translate) => string
  }
> = {
  'chat-ui-here': {
    title: (t) => t('featureTips.chatUiHere.title', 'Chat UI is here'),
    description: (t) =>
      t(
        'featureTips.chatUiHere.offIntro',
        'Agents can now open as a chat, with rich messages, visuals and images.'
      ),
    ctaLabel: (t) => t('featureTips.chatUiHere.cta', 'Use Chat UI')
  },
  'bots-teammate': {
    title: (t) => t('featureTips.botsTeammate.title', 'Your AI teammate'),
    description: (t) =>
      t(
        'featureTips.botsTeammate.description',
        'Ask it in a thread. It runs the work, gets it reviewed and brings back a pull request.'
      ),
    ctaLabel: (t) => t('featureTips.botsTeammate.cta', 'Create a bot')
  },
  'agent-session-search': {
    title: (t) =>
      t('auto.components.feature.tips.feature.tip.copy.f98e9d1bad', 'Search every agent session'),
    description: (t) =>
      t(
        'auto.components.feature.tips.feature.tip.copy.990cc29865',
        'Find any past conversation by what was said in it, then pick up where the agent left off.'
      ),
    ctaLabel: (t) =>
      t('auto.components.feature.tips.feature.tip.copy.91e2719807', 'Enable session search')
  },
  'orca-cli': {
    title: (t) =>
      t(
        'auto.components.feature.tips.feature.tip.copy.3eacedec93',
        'Let agents drive Orca with the Orca CLI'
      ),
    description: (t) =>
      t(
        'auto.components.feature.tips.feature.tip.copy.8d54d0ff53',
        'Enable agents to coordinate child worktrees and communicate between worktrees.'
      ),
    ctaLabel: (t) =>
      t('auto.components.feature.tips.feature.tip.copy.0080bc86eb', 'Install CLI & Skills')
  },
  'cmd-j-palette': {
    // Keep "<shortcut>" so CmdJPaletteTipDialog can inline the live keybinding.
    title: (t) =>
      t(
        'auto.components.feature.tips.feature.tip.copy.9b58bc5d7a',
        'Jump to a worktree with <shortcut>'
      ),
    description: (t) =>
      t(
        'auto.components.feature.tips.feature.tip.copy.655fc3cb5a',
        'Search worktrees, switch tabs, tweak settings, or spin up a new worktree, all without leaving the keyboard.'
      ),
    ctaLabel: (t) => t('auto.components.feature.tips.feature.tip.copy.eb5e9e90ec', 'Got it')
  },
  'voice-dictation': {
    title: (t) =>
      t('auto.components.feature.tips.feature.tip.copy.5221facada', 'Dictate into any pane'),
    description: (t) =>
      t(
        'auto.components.feature.tips.feature.tip.copy.5d69275490',
        'Start voice dictation in any focused pane, then use the shortcut again to stop.'
      ),
    ctaLabel: (t) =>
      t('auto.components.feature.tips.feature.tip.copy.24aaad376f', 'Set up dictation')
  }
}

/** Map shared English feature-tip catalog fields to the active UI locale. */
export function localizeFeatureTip(tip: FeatureTip, t: Translate): FeatureTip {
  const copy = FEATURE_TIP_COPY[tip.id]
  return {
    ...tip,
    title: copy.title(t),
    description: copy.description(t),
    ctaLabel: copy.ctaLabel(t)
  }
}
