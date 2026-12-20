import { useState } from 'react'
import { Bot } from 'lucide-react'
import { Select, SelectContent, SelectItem, SelectTrigger } from '@/components/ui/select'
import { useTranslate } from '@/i18n/use-translate'
import {
  isOpenCodeMode,
  openCodeDefaultAgents,
  type OpenCodeAgentMenu
} from '../../../../../../shared/agent-session/options/permissions/agent-session-interaction-mode'
import { runSessionOptionSurfaceCall } from '../../session/options/controls/native-chat-session-option-surface-call'
import { useHarnessSwitcherEntries } from '../../session/options/controls/use-harness-switcher-entries'
import type { NativeChatHarnessSwitchControl } from '../../session/options/structured/use-native-chat-harness-switch'
import type { NativeChatComposerActionsProps } from './NativeChatComposerActions'

type Props = Pick<
  NativeChatComposerActionsProps,
  'sessionOptionsSurface' | 'sessionOptionsSnapshot' | 'harnessSwitch'
>

function AgentSelect({
  menu,
  value,
  onPick
}: {
  menu?: OpenCodeAgentMenu
  value?: string
  onPick?: (value: string) => Promise<unknown>
}) {
  const t = useTranslate()
  const [pending, setPending] = useState<string | null>(null)
  const current = pending ?? value ?? (menu !== undefined ? menu.currentValue : 'default')
  const choices = menu?.choices.length ? menu.choices : openCodeDefaultAgents
  const label =
    current !== undefined
      ? (choices.find((row) => row.value === current)?.label ??
        (isOpenCodeMode(current) ? current.slice('opencode:'.length) : current))
      : (menu?.currentLabel ?? t('components.native-chat.composer.openCodeAgentFallback', 'Agent'))
  return (
    <Select
      value={current ?? ''}
      disabled={!onPick || pending !== null}
      onValueChange={(next) => {
        if (onPick && next) {
          runSessionOptionSurfaceCall(next, setPending, () => onPick(next))
        }
      }}
    >
      <SelectTrigger
        size="xs"
        variant="ghost"
        aria-label={t('components.native-chat.composer.openCodeAgent', 'OpenCode agent')}
        className="max-w-36"
      >
        <Bot className="size-3.5" />
        <span className="truncate">{label}</span>
      </SelectTrigger>
      <SelectContent position="popper" side="top" align="start">
        {choices.map((choice) => (
          <SelectItem key={choice.value} value={choice.value}>
            {choice.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
}

function SwitchingAgent({ control }: { control: NativeChatHarnessSwitchControl }) {
  const agent = control.selectedAgent === 'opencode2' ? 'opencode2' : 'opencode'
  const { entries } = useHarnessSwitcherEntries(control, agent, true)
  const catalog = (control.entries ?? entries).find((entry) => entry.agent === agent)?.catalog
  const options = control.pickedTargetSelection?.options
  return (
    <AgentSelect
      menu={catalog?.origin === 'unknown' ? undefined : catalog?.openCodeAgents}
      value={options?.interactionMode}
      onPick={(value) =>
        control.switchTo(agent, { ...options, interactionMode: value }, control.targetModelLabel)
      }
    />
  )
}

export function NativeChatOpenCodeAgentPicker({
  sessionOptionsSurface: surface,
  sessionOptionsSnapshot: snapshot,
  harnessSwitch
}: Props) {
  if (harnessSwitch?.pendingSwitch) {
    return <SwitchingAgent control={harnessSwitch} />
  }
  const mode = snapshot.find((row) => row.id === 'interactionMode')
  const menu =
    mode?.kind.type === 'select'
      ? {
          ...(mode.kind.currentValue !== undefined ? { currentValue: mode.kind.currentValue } : {}),
          ...(mode.kind.placeholder ? { currentLabel: mode.kind.placeholder } : {}),
          choices: mode.kind.choices
        }
      : undefined
  return (
    <AgentSelect
      menu={menu}
      onPick={
        surface && mode?.settable
          ? (value) => surface.setOption('interactionMode', value)
          : undefined
      }
    />
  )
}
