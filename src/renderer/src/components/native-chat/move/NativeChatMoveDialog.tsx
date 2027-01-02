import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { HostRowIcon } from '@/components/host-picker/host-row-icon'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { DialogCancel } from '@/components/ui/dialog-parts'
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group'
import { useTranslate } from '@/i18n/use-translate'
import { structuredAgentLabel } from '@/lib/agent-session/launch/structured-agent-session-launch-label'
import { cn } from '@/lib/class-names'
import { connectRuntimeHostAndReloadProjects } from '@/runtime/hosts/connections/runtime-environment-explicit-connect'
import { readComputerName } from '@/runtime/hosts/display/computer-name'
import { runChatMove } from '@/runtime/native-chat/chat-move-runs'
import { appStoreActions } from '@/store/actions'
import {
  NativeChatMoveRetry,
  NativeChatMoveRowFix,
  NativeChatMoveSetLocation
} from './NativeChatMoveRowFix'
import type { MovableChat } from './native-chat-move-context'
import {
  chatMoveBlockedWords,
  chatMoveComputerWords,
  chatMoveSentence
} from './native-chat-move-words'
import { useChatMoveComputers, type MoveComputer } from './use-chat-move-computers'

export default function NativeChatMoveDialog({
  chat,
  repoId,
  opener,
  onClose
}: {
  chat: MovableChat
  repoId: string | undefined
  opener: React.RefObject<HTMLElement | null>
  onClose: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const { sessionId, target } = chat
  const agent = structuredAgentLabel(chat.agent)
  const { rows, settled, facts, ownGitTooOld, thisComputer, askAgain } = useChatMoveComputers(chat)
  const [picked, setPicked] = useState('')
  const [locating, setLocating] = useState<MoveComputer | null>(null)
  const from = target.kind === 'environment' ? target.environmentId : null
  const [stays, setStays] = useState<string | null>(null)
  useEffect(() => {
    if (from !== null) {
      void readComputerName(target).then(setStays)
    }
  }, [from, target])

  const blocked = ownGitTooOld
    ? t(
        'components.native-chat.move.blocked.oldGit',
        'This chat can’t move: Git on {{computer}} is too old.',
        { computer: stays ?? thisComputer }
      )
    : rows.flatMap(({ reason }) => (reason && chatMoveBlockedWords(reason, t)) || [])[0]
  const ready = blocked ? [] : rows.filter((row) => row.reason === undefined)
  // One place to go needs no choice; among several the person picks.
  const chosen =
    ready.find((row) => row.hostId === picked) ??
    (picked === '' && settled && ready.length === 1 ? ready[0] : undefined)
  const [ranks, setRanks] = useState<ReadonlyMap<string, number>>()
  useLayoutEffect(() => {
    if (!settled || ranks) {
      return
    }
    // Ready first, then any still asked, so a late yes is not below a no. It stays put after that.
    const rank = ({ reason }: MoveComputer) => (reason === null ? 1 : reason || blocked ? 2 : 0)
    setRanks(new Map(rows.map((row) => [row.hostId, rank(row)])))
  }, [blocked, ranks, rows, settled])
  const listed = ranks
    ? rows.toSorted((a, b) => (ranks.get(a.hostId) ?? 2) - (ranks.get(b.hostId) ?? 2))
    : null

  const someOld = rows.some((row) => row.reason === 'needs-update')
  useEffect(() => {
    if (someOld) {
      void appStoreActions.refreshRemoteServerUpdates()
    }
  }, [someOld])

  const move = async (to: MoveComputer): Promise<void> => {
    onClose()
    await runChatMove({
      action: 'start',
      sessionId,
      from,
      to: to.environmentId,
      sourceLabel: await readComputerName(target),
      targetLabel: to.label
    })
  }

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        size="flush"
        className="max-h-[calc(100vh-3rem)] grid-rows-[auto_minmax(0,1fr)_auto]"
        onOpenAutoFocus={(event) => {
          // The first choice is no answer yet, so focus starts on the window, not on a computer.
          event.preventDefault()
          if (event.currentTarget instanceof HTMLElement) {
            event.currentTarget.focus()
          }
        }}
        onCloseAutoFocus={(event) => {
          event.preventDefault()
          opener.current?.focus()
        }}
      >
        <div className="p-6 pb-4">
          <DialogHeader className="text-left">
            <DialogTitle>
              {t('components.native-chat.move.title', 'Move to another computer')}
            </DialogTitle>
            <DialogDescription>
              {blocked ??
                chatMoveSentence(
                  facts && {
                    project: facts.projects.length > 0,
                    cleared: facts.cleared,
                    largeFiles: facts.largeFiles
                  },
                  stays,
                  t
                )}
            </DialogDescription>
          </DialogHeader>
        </div>
        <RadioGroup
          aria-label={t('components.native-chat.move.computers', 'Computer')}
          aria-busy={!listed || undefined}
          value={chosen?.hostId ?? ''}
          onValueChange={setPicked}
          className="min-h-0"
        >
          <div className="grid min-h-0 grid-cols-[minmax(0,1fr)] gap-3 overflow-y-auto px-6 pt-1 pb-6 scrollbar-sleek">
            {listed
              ? listed.map((row) => (
                  <ComputerRow
                    key={row.hostId}
                    row={row}
                    blocked={blocked !== undefined}
                    chat={chat}
                    words={
                      row.reason &&
                      !chatMoveBlockedWords(row.reason, t) &&
                      !(ownGitTooOld && row.reason === 'git-too-old')
                        ? chatMoveComputerWords(row.reason, { agent, here: thisComputer, t })
                        : undefined
                    }
                    onLocate={() => setLocating(row)}
                    onAskAgain={() => askAgain(row.environmentId)}
                    onClose={onClose}
                  />
                ))
              : [126, 94, 110].map((width) => (
                  <div key={width} className="flex h-5 items-center gap-2.5" aria-hidden>
                    <span className="size-4 animate-pulse rounded-full bg-muted-foreground/20 motion-reduce:animate-none" />
                    <span
                      className="h-3 animate-pulse rounded bg-muted-foreground/20 motion-reduce:animate-none"
                      style={{ width }}
                    />
                  </div>
                ))}
          </div>
        </RadioGroup>
        <DialogFooter variant="panel">
          <DialogCancel />
          <Button
            type="button"
            size="sm"
            className="min-w-0 max-w-80 shrink"
            disabled={!chosen}
            title={
              chosen &&
              t('components.native-chat.move.moveTo', 'Move to {{computer}}', {
                computer: chosen.label
              })
            }
            onClick={() => chosen && void move(chosen)}
          >
            <span className="truncate">
              {chosen
                ? t('components.native-chat.move.moveTo', 'Move to {{computer}}', {
                    computer: chosen.label
                  })
                : t('components.native-chat.move.move', 'Move')}
            </span>
          </Button>
        </DialogFooter>
        {locating ? (
          <NativeChatMoveSetLocation
            computer={locating}
            repoId={repoId}
            onClose={() => setLocating(null)}
            onReady={() => {
              setLocating(null)
              askAgain(locating.environmentId)
            }}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  )
}

function ComputerRow({
  row: { hostId, environmentId, label, reason },
  blocked,
  chat,
  words,
  onLocate,
  onAskAgain,
  onClose
}: {
  row: MoveComputer
  blocked: boolean
  chat: MovableChat
  words: string | undefined
  onLocate: () => void
  onAskAgain: () => void
  onClose: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const [connecting, setConnecting] = useState(false)
  const off = blocked || reason !== undefined
  const id = `move-to-${hostId}`
  const row = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const element = row.current
    return () => {
      if (element?.contains(document.activeElement)) {
        element.closest<HTMLElement>('[role=dialog]')?.focus()
      }
    }
  }, [])
  const radio = useRef<HTMLButtonElement>(null)
  useLayoutEffect(() => {
    // The browser takes focus off a choice that can no longer be made; it stays in the window.
    if (off && radio.current && document.activeElement === radio.current) {
      radio.current.closest<HTMLElement>('[role=dialog]')?.focus()
    }
  }, [off])
  const shown = connecting ? t('components.native-chat.move.connecting', 'Connecting…') : words
  return (
    <div
      ref={row}
      className={cn(
        'group/computer flex items-start gap-2.5 text-sm',
        off && 'text-muted-foreground'
      )}
    >
      <RadioGroupItem
        ref={radio}
        id={id}
        value={hostId}
        disabled={off}
        aria-describedby={shown ? `${id}-why` : undefined}
        variant="filled"
        className="mt-0.5"
      />
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <label htmlFor={id} className="flex min-w-0 items-center gap-1.5">
          <HostRowIcon hostId={hostId} className="size-3.5 shrink-0" />
          <span className="truncate" title={label}>
            {label}
          </span>
        </label>
        {shown ? (
          <p className="text-xs text-muted-foreground">
            <span id={`${id}-why`}>{shown}</span>
            {blocked || connecting ? null : reason === 'invalid' ? (
              <NativeChatMoveRetry onAskAgain={onAskAgain} />
            ) : environmentId ? (
              <NativeChatMoveRowFix
                reason={reason}
                environmentId={environmentId}
                chat={chat}
                onConnect={() => {
                  setConnecting(true)
                  void connectRuntimeHostAndReloadProjects(environmentId).finally(() =>
                    setConnecting(false)
                  )
                }}
                onLocate={onLocate}
                onClose={onClose}
              />
            ) : null}
          </p>
        ) : null}
      </div>
    </div>
  )
}
