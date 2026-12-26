// A room's scheduled messages: the waiting ones, writing one, then the day and time it sends.
import { useEffect, useRef, useState } from 'react'
import { X } from 'lucide-react-native'
import type { BotGroup } from '../../../src/shared/bots/groups/bot-group'
import {
  BOT_GROUP_ROOM_LIMITS,
  scheduledPostId,
  type BotGroupScheduledPost
} from '../../../src/shared/bots/groups/bot-group-room-marks'
import { BottomDrawer } from '../components/bottom-drawer/BottomDrawer'
import { TextField } from '../components/composer-input/TextField'
import { ListGroup, ListRow } from '../components/list/ListGroup'
import { NavBarButton } from '../components/nav-bar/NavBarButton'
import { SheetHeader } from '../components/nav-bar/SheetHeader'
import { PickerListDrawer } from '../components/sheets/PickerListDrawer'
import { useNow } from '../hooks/use-now'
import { intlLocaleFor } from '../i18n/ui-intl-locale'
import { useMobileTranslation, useMobileUiLocale } from '../i18n/use-mobile-translation'
import { randomV4Uuid } from '../platform/random-v4-uuid'
import { SettingsNote } from '../settings/settings-screen-frame'
import { spacing } from '../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../theme/themed-styles'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { botFailureMessage } from './core/bot-failure-message'
import { groupSchedule, groupScheduled, groupUnschedule } from './bot-group-operations'

type Step = 'list' | 'write' | 'day' | 'time'

const DAYS = 60
const HALF_HOUR_MS = 30 * 60_000

export function MobileBotGroupScheduleSheets({
  visible,
  client,
  group,
  threadId,
  draft,
  onClose
}: {
  visible: boolean
  client: RpcClient
  group: Pick<BotGroup, 'id' | 'name' | 'threads'>
  threadId: string | undefined
  /** The room's draft, when it is what goes out; null opens the waiting list. */
  draft: { text: string; clearForSend: (sent: string) => void } | null
  onClose: () => void
}) {
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const intlLocale = intlLocaleFor(useMobileUiLocale())
  const now = useNow(30_000, visible)
  const [step, setStep] = useState<Step>(draft ? 'day' : 'list')
  const [text, setText] = useState(draft?.text ?? '')
  const [day, setDay] = useState(0)
  const [posts, setPosts] = useState<BotGroupScheduledPost[]>([])
  const [reads, setReads] = useState(0)
  const [error, setError] = useState<string | null>(null)
  const unconfirmed = useRef<{ key: string; postId: string } | null>(null)
  const groupId = group.id
  useEffect(() => {
    if (!visible) {
      return
    }
    let closed = false
    void groupScheduled
      .request(client, { groupId })
      .then((reply) => {
        const listed = groupScheduled.interpret(reply).posts
        if (!closed) {
          setPosts(listed)
        }
      })
      .catch(
        (failure: unknown) => !closed && setError(botFailureMessage(failure) ?? String(failure))
      )
    return () => {
      closed = true
    }
    // `now`: a post that goes out meanwhile leaves the list.
  }, [client, groupId, visible, reads, now])
  const run = async (change: () => Promise<unknown>): Promise<boolean> => {
    try {
      await change()
      setError(null)
      setReads((count) => count + 1)
      return true
    } catch (failure) {
      setError(botFailureMessage(failure) ?? String(failure))
      return false
    }
  }
  const schedule = async (dueAt: number) => {
    setStep('list')
    const attempt = scheduledPostId(
      unconfirmed.current,
      JSON.stringify([groupId, threadId, text.trim(), dueAt]),
      randomV4Uuid
    )
    unconfirmed.current = attempt
    const sent = await run(async () =>
      groupSchedule.interpret(
        await groupSchedule.request(client, {
          groupId,
          ...(threadId ? { threadId } : {}),
          postId: attempt.postId,
          text: text.trim(),
          dueAt
        })
      )
    )
    if (sent) {
      unconfirmed.current = null
      draft?.clearForSend(draft.text)
      // Words written while this was on its way are the next message.
      setText((current) => (current === text ? '' : current))
    }
  }
  const close = () => {
    setStep('list')
    setError(null)
    onClose()
  }
  const roomName = (id: string | undefined) =>
    id === undefined
      ? group.name
      : (group.threads?.find((thread) => thread.id === id)?.title ??
        t('bots.groups.newThreadTab', 'New thread'))
  const dayName = new Intl.DateTimeFormat(intlLocale, {
    weekday: 'short',
    month: 'short',
    day: 'numeric'
  })
  const timeName = new Intl.DateTimeFormat(intlLocale, { hour: 'numeric', minute: '2-digit' })
  const whenName = new Intl.DateTimeFormat(intlLocale, {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit'
  })
  const startOfDay = (plusDays: number) => {
    const at = new Date(now)
    at.setHours(0, 0, 0, 0)
    at.setDate(at.getDate() + plusDays)
    return at.getTime()
  }
  const timesOf = (from: number) => {
    const end = new Date(from)
    end.setDate(end.getDate() + 1)
    const count = Math.round((end.getTime() - from) / HALF_HOUR_MS)
    return Array.from({ length: count }, (_, index) => from + index * HALF_HOUR_MS).filter(
      (at) => at > now
    )
  }
  const days = Array.from({ length: DAYS }, (_, index) => startOfDay(index))
    .filter((from) => timesOf(from).length > 0)
    .map((from) => ({
      id: String(from),
      label:
        from === startOfDay(0)
          ? t('bots.items.snooze.today', 'Today')
          : from === startOfDay(1)
            ? t('bots.items.snooze.tomorrow', 'Tomorrow')
            : dayName.format(from),
      from
    }))
  const title = t('bots.groups.schedule.open', 'Scheduled messages')
  const messageLabel = t('bots.groups.schedule.message', 'Message')
  return (
    <>
      <BottomDrawer visible={visible && (step === 'list' || step === 'write')} onClose={close}>
        {step === 'write' ? (
          <>
            <SheetHeader
              title={t('bots.groups.schedule.new', 'Schedule a message')}
              subtitle={roomName(threadId)}
              leading={{ label: t('common.cancel', 'Cancel'), onPress: () => setStep('list') }}
              trailing={{
                label: t('bots.groups.schedule.next', 'Next'),
                onPress: () => setStep('day'),
                disabled: text.trim() === ''
              }}
            />
            <TextField
              accessibilityLabel={messageLabel}
              placeholder={messageLabel}
              value={text}
              onChangeText={setText}
              multiline
              autoFocus
              maxLength={BOT_GROUP_ROOM_LIMITS.text}
              style={styles.field}
            />
          </>
        ) : (
          <>
            <SheetHeader title={title} onClose={close} />
            <ListGroup>
              {posts.map((post) => (
                <ListRow
                  key={post.id}
                  title={post.text}
                  wrapTitle
                  titleLines={2}
                  subtitle={[
                    post.author.id === null ? t('bots.groups.post.you', 'You') : post.author.name,
                    roomName(post.threadId),
                    whenName.format(post.dueAt),
                    ...(post.error
                      ? [
                          t('bots.groups.schedule.failed', 'Not sent: {{reason}}', {
                            reason: post.error
                          })
                        ]
                      : [])
                  ].join(' · ')}
                  accessory={
                    <NavBarButton
                      icon={X}
                      accessibilityLabel={t(
                        'bots.groups.schedule.remove',
                        'Remove scheduled message'
                      )}
                      onPress={() =>
                        void run(async () =>
                          groupUnschedule.interpret(
                            await groupUnschedule.request(client, { groupId, postId: post.id })
                          )
                        )
                      }
                    />
                  }
                />
              ))}
              <ListRow
                key="new"
                title={t('bots.groups.schedule.new', 'Schedule a message')}
                accent
                onPress={() => setStep('write')}
              />
            </ListGroup>
            <SettingsNote error={error !== null}>
              {error ??
                t(
                  'bots.groups.schedule.closedNote',
                  'If Orca is closed then, it sends when Orca next opens.'
                )}
            </SettingsNote>
          </>
        )}
      </BottomDrawer>
      <PickerListDrawer
        visible={visible && step === 'day'}
        title={t('bots.groups.schedule.pickDay', 'Send on which day?')}
        items={days}
        selectedId=""
        onSelect={(picked) => {
          setDay(picked.from)
          setStep('time')
        }}
        onClose={() => setStep((current) => (current === 'day' ? 'write' : current))}
      />
      <PickerListDrawer
        visible={visible && step === 'time'}
        title={t('bots.items.snooze.pickHour', 'At what time?')}
        items={timesOf(day).map((at) => ({ id: String(at), label: timeName.format(at), at }))}
        selectedId=""
        onSelect={(picked) => void schedule(picked.at)}
        onClose={() => setStep((current) => (current === 'time' ? 'day' : current))}
      />
    </>
  )
}

const stylesSheet = themedStyleSheet(() => ({
  field: { marginTop: spacing.sm, minHeight: 96 }
}))
