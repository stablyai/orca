import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { useTranslate } from '@/i18n/use-translate'
import type {
  ConversationReferencePage,
  ConversationSelection
} from '#shared/conversation-reference'

function validSelection(
  choice: ConversationSelection | undefined,
  start: number,
  stop: number,
  maxTurns: number
) {
  return (
    choice &&
    (choice.kind === 'messages'
      ? Number.isInteger(choice.first) &&
        Number.isInteger(choice.last) &&
        choice.first >= start - 1 &&
        choice.first <= choice.last &&
        choice.last < stop
      : choice.kind !== 'recent' ||
        (Number.isInteger(choice.turns) && choice.turns > 0 && choice.turns <= maxTurns))
  )
}

export function NativeChatReferenceScope({
  page,
  excerpt,
  busy,
  apply
}: {
  page: ConversationReferencePage
  excerpt?: Extract<ConversationSelection, { kind: 'excerpt' }>
  busy: boolean
  apply: (choice: ConversationSelection, follow: 'live' | 'snapshot') => void
}): React.JSX.Element {
  const t = useTranslate()
  const original = page.selection
  const [kind, setKind] = useState<string>(original?.kind ?? 'all')
  const [mode, setMode] = useState(page.follow ?? 'snapshot')
  const [first, setFirst] = useState(String((page.first ?? 0) + 1))
  const [last, setLast] = useState(String((page.last ?? 0) + 1))
  const [n, setN] = useState(String(original?.kind === 'recent' ? original.turns : 3))
  const start = (page.first ?? 0) + 1
  const stop = (page.last ?? 0) + 1
  const maxTurns = original?.kind === 'recent' ? original.turns : 10000
  const choice: ConversationSelection | undefined =
    kind === 'all'
      ? { kind: 'all' }
      : kind === 'messages'
        ? { kind: 'messages', first: Number(first) - 1, last: Number(last) - 1 }
        : kind === 'recent'
          ? { kind: 'recent', turns: Number(n) }
          : (excerpt ?? (original?.kind === 'excerpt' ? original : undefined))
  const valid = validSelection(choice, start, stop, maxTurns)
  return (
    <div className="flex min-w-0 flex-wrap items-end gap-2 rounded-md border border-border p-2 text-xs">
      <Select value={kind} onValueChange={setKind} disabled={busy}>
        <SelectTrigger
          aria-label={t('components.native-chat.conversationReference.scope', 'Reference scope')}
          className="min-w-0 max-w-full"
        >
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {original?.kind === 'all' && (
            <SelectItem value="all">
              {t('components.native-chat.conversationReference.all', 'Entire conversation')}
            </SelectItem>
          )}
          {(original?.kind === 'all' || original?.kind === 'recent') && (
            <SelectItem value="recent">
              {t('components.native-chat.conversationReference.recent', 'Latest turns')}
            </SelectItem>
          )}
          {original?.kind !== 'excerpt' && (
            <SelectItem value="messages">
              {t('components.native-chat.conversationReference.range', 'Message range')}
            </SelectItem>
          )}
          <SelectItem value="excerpt">
            {t('components.native-chat.conversationReference.excerpt', 'Selected text')}
          </SelectItem>
        </SelectContent>
      </Select>
      {kind === 'recent' && (
        <label>
          {t('components.native-chat.conversationReference.turns', 'Turns')}
          <Input
            type="number"
            min={1}
            max={maxTurns}
            value={n}
            className="w-20"
            onChange={(e) => setN(e.target.value)}
          />
        </label>
      )}
      {kind === 'messages' && (
        <>
          <label>
            {t('components.native-chat.conversationReference.first', 'First message')}
            <Input
              type="number"
              min={start}
              max={stop}
              value={first}
              className="w-24"
              onChange={(e) => setFirst(e.target.value)}
            />
          </label>
          <label>
            {t('components.native-chat.conversationReference.last', 'Last message')}
            <Input
              type="number"
              min={start}
              max={stop}
              value={last}
              className="w-24"
              onChange={(e) => setLast(e.target.value)}
            />
          </label>
        </>
      )}
      <Select
        value={mode}
        onValueChange={(value) => setMode(value === 'live' ? 'live' : 'snapshot')}
        disabled={busy}
      >
        <SelectTrigger
          aria-label={t('components.native-chat.conversationReference.version', 'Version')}
          className="min-w-0 max-w-full"
        >
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="live">
            {t('components.native-chat.conversationReference.live', 'Follow source')}
          </SelectItem>
          <SelectItem value="snapshot">
            {t('components.native-chat.conversationReference.fixed', 'Fixed version')}
          </SelectItem>
        </SelectContent>
      </Select>
      <Button
        size="sm"
        disabled={busy || !valid}
        onClick={() => {
          if (choice) {
            apply(choice, mode)
          }
        }}
      >
        {t('components.native-chat.conversationReference.apply', 'Apply')}
      </Button>
      {kind === 'excerpt' && (
        <p className="w-full text-muted-foreground">
          {choice?.kind === 'excerpt'
            ? t(
                'components.native-chat.conversationReference.selection',
                'Message #{{number}} · {{length}} characters',
                { number: choice.message + 1, length: choice.end - choice.start }
              )
            : t(
                'components.native-chat.conversationReference.selectHelp',
                'Select text within one message below.'
              )}
        </p>
      )}
      {mode === 'live' && (kind === 'excerpt' || kind === 'messages') && (
        <p className="text-muted-foreground">
          {t(
            'components.native-chat.conversationReference.anchorHelp',
            'The selected positions stay fixed. If the source changes there, attach it again.'
          )}
        </p>
      )}
    </div>
  )
}
