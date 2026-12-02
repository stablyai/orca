import React, { useState } from 'react'
import { ArrowUp, Bot, ChevronDown, Folder, Layers, Users } from 'lucide-react'
import { toast } from 'sonner'
import { useShallow } from 'zustand/react/shallow'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { useAppStore } from '@/store/index'
import { useTranslate } from '@/i18n/use-translate'
import { formatAgentTypeLabel } from '../../../../shared/agent-status/presentation/agent-type-label'
import { isOfficeBotMode, type Office } from '../../../../shared/offices/office-record'
import { sendOfficePost, type OfficeSendFailure } from './office-send'
import { describeOfficeRunsIn } from './office-runs-in'
import { useOfficeBotModeLabel } from './office-bot-mode'

const EVERYONE = '__everyone__'

/** The office chat's composer: who the post goes to, the Orca Bot's part, and where it runs. */
export function OfficeComposer({ office }: { office: Office }): React.JSX.Element {
  const t = useTranslate()
  const [text, setText] = useState('')
  const [to, setTo] = useState<string>(EVERYONE)
  const setOfficeBotMode = useAppStore((s) => s.setOfficeBotMode)
  const setOfficeDialog = useAppStore((s) => s.setOfficeDialog)
  const runsIn = useAppStore(useShallow((s) => describeOfficeRunsIn(s, office.runsIn)))
  const modeLabel = useOfficeBotModeLabel()
  const members = office.members.filter((member) => member.enabled)
  const target = members.find((member) => member.agent === to)
  const botOn = office.bot.mode !== 'off'

  const failureText = (failure: OfficeSendFailure): string =>
    failure === 'no-workspace' || failure === 'workspace-missing'
      ? t('office.send.noWorkspace', 'Choose where this office runs first.')
      : failure === 'no-agents'
        ? t('office.send.noAgents', 'Turn on at least one agent in this office first.')
        : t('office.send.empty', 'Write something to send.')

  const send = (): void => {
    const result = sendOfficePost({
      officeId: office.id,
      text,
      to: botOn || !target ? null : [target.agent]
    })
    if (result.ok) {
      setText('')
      return
    }
    toast.error(failureText(result.failure))
    if (result.failure === 'no-workspace' || result.failure === 'workspace-missing') {
      setOfficeDialog({ officeId: office.id })
    }
  }

  const placeholder = botOn
    ? t('office.composer.placeholderBot', 'Ask the Orca Bot to plan or hand out work')
    : t('office.composer.placeholder', 'Message the office, or pick one agent to send to')

  return (
    <div className="mx-auto w-full max-w-(--chat-content-max-width) shrink-0 px-4 pb-2">
      <div className="flex flex-col gap-3 rounded-2xl border border-chat-composer-border bg-chat-composer-surface px-3.5 pt-3 pb-2">
        <textarea
          value={text}
          rows={2}
          placeholder={placeholder}
          aria-label={placeholder}
          className="max-h-60 min-h-10 w-full resize-none bg-transparent text-sm text-chat-foreground placeholder:text-chat-foreground-faint focus:outline-none"
          onChange={(event) => setText(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
              event.preventDefault()
              send()
            }
          }}
        />
        <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
          {botOn ? null : (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button type="button" variant="ghost" size="xs">
                  <Users />
                  {target
                    ? t('office.composer.toOne', 'To {{agent}}', {
                        agent: formatAgentTypeLabel(target.agent)
                      })
                    : t('office.composer.toEveryone', 'To everyone')}
                  <ChevronDown />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start">
                <DropdownMenuRadioGroup
                  value={target ? target.agent : EVERYONE}
                  onValueChange={setTo}
                >
                  <DropdownMenuRadioItem value={EVERYONE}>
                    {t('office.composer.everyone', 'Everyone')}
                  </DropdownMenuRadioItem>
                  {members.map((member) => (
                    <DropdownMenuRadioItem key={member.agent} value={member.agent}>
                      {formatAgentTypeLabel(member.agent)}
                    </DropdownMenuRadioItem>
                  ))}
                </DropdownMenuRadioGroup>
              </DropdownMenuContent>
            </DropdownMenu>
          )}
          <div className="ml-auto flex items-center gap-1.5">
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button type="button" variant="ghost" size="xs">
                  <Bot />
                  {t('office.composer.bot', 'Orca Bot · {{mode}}', {
                    mode: modeLabel(office.bot.mode)
                  })}
                  <ChevronDown />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuRadioGroup
                  value={office.bot.mode}
                  onValueChange={(mode) =>
                    isOfficeBotMode(mode) && setOfficeBotMode(office.id, mode)
                  }
                >
                  {(['off', 'discuss', 'delegate'] as const).map((mode) => (
                    <DropdownMenuRadioItem key={mode} value={mode}>
                      {modeLabel(mode)}
                    </DropdownMenuRadioItem>
                  ))}
                </DropdownMenuRadioGroup>
              </DropdownMenuContent>
            </DropdownMenu>
            <Button
              type="button"
              size="icon-sm"
              aria-label={t('office.composer.send', 'Send')}
              disabled={text.trim().length === 0}
              onClick={send}
            >
              <ArrowUp className="size-4" />
            </Button>
          </div>
        </div>
      </div>
      <div className="mt-1 flex h-5.5 min-w-0 items-center gap-3 px-3 text-2xs text-chat-foreground-faint">
        {runsIn ? (
          <>
            <span className="inline-flex min-w-0 items-center gap-1 truncate">
              <Folder className="size-3 shrink-0" aria-hidden />
              {runsIn.project} · {runsIn.workspace}
            </span>
            {runsIn.taskGroup ? (
              <span className="inline-flex min-w-0 items-center gap-1 truncate">
                <Layers className="size-3 shrink-0" aria-hidden />
                {runsIn.taskGroup}
              </span>
            ) : null}
          </>
        ) : (
          <button
            type="button"
            className="underline-offset-2 hover:text-foreground hover:underline"
            onClick={() => setOfficeDialog({ officeId: office.id })}
          >
            {t('office.composer.chooseRunsIn', 'Choose where this office runs')}
          </button>
        )}
      </div>
    </div>
  )
}
