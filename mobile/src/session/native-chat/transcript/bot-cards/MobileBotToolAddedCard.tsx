// A tool this chat's bot gave itself: one line once it's added and needs nothing, a card while it
// needs a sign-in or can't be reached. Its details sheet holds when it was added, the paste-back and Remove.
import { useCallback, useEffect, useState } from 'react'
import { Text } from 'react-native'
import { KeyRound, Wrench } from 'lucide-react-native'
import type { NativeChatBotCardValues } from '../../../../../../src/shared/native-chat/bot-cards/native-chat-bot-card-kind'
import type { BotToolSignInLeft } from '../../../../../../src/shared/bot-tools'
import { botToolAddedCardView } from '../../../../../../src/shared/bots/tools/bot-tool-added-card-view'
import {
  botToolSubtitle,
  botToolTitle
} from '../../../../../../src/shared/bots/tools/bot-tool-labels'
import {
  botToolSignInFace,
  type BotToolSignInFace
} from '../../../../../../src/shared/bots/tools/bot-tool-sign-in-face'
import { toolChangeErrorText } from '../../../../bots/core/bot-failure-message'
import {
  botToolsListRead,
  botToolRemove,
  type PhoneOwnTool
} from '../../../../bots/tools/bot-tool-operations'
import {
  botToolSignInActionLabel,
  botToolSignInLeftText,
  botToolSignInLine
} from '../../../../bots/tools/bot-tool-words'
import { useBotToolPhoneSignIn } from '../../../../bots/tools/use-bot-tool-phone-sign-in'
import type { Translate } from '../../../../i18n/mobile-i18n'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { themedStyleSheet, useThemedStyles } from '../../../../theme/themed-styles'
import {
  MobileNativeChatDetailsSheet,
  useMobileNativeChatDetailsSheet
} from '../kit/MobileNativeChatDetailsSheet'
import {
  MobileNativeChatNotificationRow,
  NOTIFICATION_MARK
} from '../kit/MobileNativeChatNotificationRow'
import { MobileNativeChatStatusCard } from '../kit/MobileNativeChatStatusCard'
import { chatMetaType } from '../messages/mobile-native-chat-message-styles'
import { useMobileMessageTime } from '../messages/use-mobile-message-time'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'
import { mobileBotToolAddedSay } from './mobile-bot-card-copy'
import { useMobileBotCardHost } from './mobile-bot-card-host'
import { MobileBotToolAddedSheetBody } from './MobileBotToolAddedSheet'

/** The status card's title for a face that needs the owner; null when the tool needs nothing. */
function needsYouTitle(face: BotToolSignInFace | null, tool: string, t: Translate): string | null {
  switch (face) {
    case 'needs-sign-in':
      return t('chat.botCards.tool.needsSignIn', '{{tool}} needs sign-in', { tool })
    case 'sign-in-again':
      return t('chat.botCards.tool.signInAgain', 'Sign in to {{tool}} again', { tool })
    case 'waiting':
      return t('chat.botCards.tool.finishInBrowser', 'Finish signing in to {{tool}}', { tool })
    case 'finishing':
      return t('chat.botCards.tool.finishing', 'Finishing {{tool}} sign-in…', { tool })
    case 'unreachable':
      return t('chat.botCards.tool.cantReach', 'Can’t reach {{tool}}', { tool })
    case 'unsupported':
      return t('chat.botCards.tool.unsupported', '{{tool}} isn’t supported yet', { tool })
    case 'update-needed':
      return t('chat.botCards.tool.updateNeeded', '{{tool}} needs a newer Orca', { tool })
    case 'signed-in':
    case null:
      return null
  }
}

export function MobileBotToolAddedCard({
  added,
  timestamp,
  fontScale
}: {
  added: NativeChatBotCardValues['toolAdded']
  timestamp: number | null
  fontScale: number
}): React.JSX.Element {
  const styles = useThemedStyles(stylesSheet)
  const colors = useMobileColors()
  const t = useMobileTranslation()
  const host = useMobileBotCardHost()
  const client = host?.client ?? null
  const hostName = host?.hostLabel ?? ''
  const { botId, tool } = added
  const sheet = useMobileNativeChatDetailsSheet()
  // The tool as the host has it now: the card's copy is from when it was added. Null until read.
  const [own, setOwn] = useState<readonly PhoneOwnTool[] | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [signInLeft, setSignInLeft] = useState<BotToolSignInLeft | null>(null)
  const [address, setAddress] = useState('')
  const read = useCallback(async () => {
    if (!client) {
      return
    }
    const tools = botToolsListRead.interpret(await botToolsListRead.request(client, { botId }))
    setOwn(tools.own ?? null)
  }, [client, botId])
  useEffect(() => {
    void read().catch(() => {})
  }, [read])
  const live = own?.find((entry) => entry.name === tool.name)
  const signIn = useBotToolPhoneSignIn({
    client,
    botId,
    tool: live ?? tool,
    hostName,
    onSignedIn: () => {
      setAddress('')
      void read().catch(() => {})
    }
  })
  const attempt = signIn.attempt
  const face = live
    ? botToolSignInFace(live, undefined, attempt !== null, signIn.failure, attempt?.finishing)
    : null
  const say = mobileBotToolAddedSay(t)
  const subtitle = botToolSubtitle(live ?? tool)
  const line = botToolSignInLine(face, t, hostName)
  const view = botToolAddedCardView(own === null ? null : live !== undefined, subtitle, line, say)
  const title = botToolTitle(tool.name)
  const action = botToolSignInActionLabel(face, t)
  const remove = () => {
    if (!client) {
      return
    }
    setBusy(true)
    setError(null)
    void botToolRemove
      .request(client, { botId, name: tool.name })
      .then((response) => {
        const removed = botToolRemove.interpret(response)
        // The host took it off, so the row says so now rather than after another read.
        setOwn((tools) => (tools ?? []).filter((entry) => entry.name !== tool.name))
        if (removed.signInLeft) {
          setSignInLeft(removed.signInLeft)
          sheet.show()
        } else {
          sheet.close()
        }
      })
      .catch((caught: unknown) => {
        setError(toolChangeErrorText(caught))
        // Closed while it waited, the row alone would hide that the tool is still there.
        sheet.show()
      })
      .finally(() => setBusy(false))
  }
  // Signing in opens the browser; the sheet waits under it for the address pasted back.
  const attempting = attempt !== null
  const { show } = sheet
  useEffect(() => {
    if (attempting) {
      show()
    }
  }, [attempting, show])
  const needsYou = view.present ? needsYouTitle(face, title, t) : null
  const shownError = error ?? signIn.error
  const hasTimestamp = timestamp != null && Number.isFinite(timestamp)
  const time = useMobileMessageTime(sheet.open && hasTimestamp)
  const addedTime = hasTimestamp ? time.dayLabel(timestamp) : ''
  const addedTimeFull = addedTime && hasTimestamp ? time.full(timestamp) : undefined
  const canOpen = view.present || Boolean(addedTime) || signInLeft !== null
  const details = canOpen ? (
    <MobileNativeChatDetailsSheet sheet={sheet} title={title} subtitle={subtitle || undefined}>
      {addedTime && !(view.present && attempting) ? (
        <Text
          style={[styles.addedAt, chatMetaType(fontScale)]}
          accessibilityLabel={addedTimeFull ? `${say('added')}, ${addedTimeFull}` : undefined}
        >
          {`${say('added')} · ${addedTime}`}
        </Text>
      ) : null}
      {signInLeft ? (
        <Text accessibilityLiveRegion="polite" style={[styles.signInLeft, chatMetaType(fontScale)]}>
          {botToolSignInLeftText(title, signInLeft, t)}
        </Text>
      ) : null}
      {view.present ? (
        <MobileBotToolAddedSheetBody
          line={line}
          signIn={signIn}
          action={action}
          address={address}
          onAddress={setAddress}
          onRemove={remove}
          removeLabel={say('remove')}
          busy={busy}
          error={shownError}
          fontScale={fontScale}
        />
      ) : null}
    </MobileNativeChatDetailsSheet>
  ) : null
  const testID = `bot-tool-added-card:${tool.name}`
  if (!needsYou) {
    const words = `${view.lead} ${title}`
    return (
      <>
        <MobileNativeChatNotificationRow
          leading={<Wrench size={NOTIFICATION_MARK} strokeWidth={2} color={colors.textMuted} />}
          title={words}
          accessibilityLabel={
            addedTimeFull
              ? [words, own !== null && !live && say('added'), addedTimeFull]
                  .filter(Boolean)
                  .join(', ')
              : undefined
          }
          onPress={canOpen ? show : undefined}
          fontScale={fontScale}
          testID={testID}
        />
        {details}
      </>
    )
  }
  const failed = face === 'unreachable' || face === 'unsupported'
  const signsIn = face === 'needs-sign-in' || face === 'sign-in-again' || attempting
  return (
    <>
      <MobileNativeChatStatusCard
        icon={signsIn ? KeyRound : Wrench}
        tone={failed ? 'red' : 'amber'}
        title={needsYou}
        meta={shownError ?? (face === 'update-needed' ? line : subtitle)}
        action={
          action
            ? { label: action, onPress: signIn.start, pending: signIn.starting || busy }
            : attempt && !attempt.finishing
              ? { label: t('bots.tools.signIn.finish', 'Finish'), onPress: show }
              : null
        }
        onPress={show}
        fontScale={fontScale}
        testID={testID}
      />
      {details}
    </>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  signInLeft: { color: colors.textPrimary },
  addedAt: { color: colors.textMuted, fontVariant: ['tabular-nums'] }
}))
