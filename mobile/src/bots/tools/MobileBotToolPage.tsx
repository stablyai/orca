// One tool's page: the details the desktop shows when its row opens, what its check found, its
// sign-in from the phone, Edit, and Remove (asked first: on a phone it is one stray tap away).
import { useState, type ReactNode } from 'react'
import { BOT_MCP_APPS } from '../../../../src/shared/bots/bot-mcp-apps'
import {
  botToolProblemOwnWords,
  botToolProblemText,
  type BotToolProblem
} from '../../../../src/shared/bot-tools'
import { botToolSignInFace } from '../../../../src/shared/bots/bot-tool-sign-in-face'
import { ListRow as SettingsListRow } from '../../components/list/ListGroup'
import { SheetHeader } from '../../components/nav-bar/SheetHeader'
import { HostUpdateNotice } from '../../host-update-notice/HostUpdateNotice'
import { ConfirmContent } from '../../components/sheets/ConfirmModal'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { useBackClaim } from '../../navigation/use-back-claim'
import { SettingsNote, SettingsSection } from '../../settings/settings-screen-frame'
import { ListRow } from '../../ui/components/ListRow'
import { ListSection } from '../../ui/components/ListSection'
import { Text } from '../../ui/components/Text'
import { View } from '../../ui/primitives'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { botAgentLabel } from '../mobile-bot-sheet-copy'
import { botToolRemove, type PhoneOwnTool } from './bot-tool-operations'
import { MobileBotToolSignInPage } from './MobileBotToolSignInPage'
import {
  botToolAppName,
  botToolSignInActionLabel,
  botToolSignInLine,
  type ToolsBot
} from './bot-tool-words'
import { useBotToolPhoneSignIn } from './use-bot-tool-phone-sign-in'
import { botMcpAppLine } from '../../../../src/shared/bots/bot-app-lines'
import { PushLevels } from '../../components/bottom-drawer/BottomDrawer'

export function MobileBotToolPage(props: {
  client: RpcClient | null
  bot: ToolsBot
  tool: PhoneOwnTool
  problem: BotToolProblem | undefined
  checking: boolean
  /** Opened from the row's Sign in: the sign-in page shows first. */
  signInFirst: boolean
  hostName: string
  online: boolean
  banner: ReactNode
  onBack: () => void
  /** The tools changed on the host: read them again, and check the servers again with `recheck`. */
  onChanged: (recheck: boolean) => void
  onCheckAgain: () => void
  onEdit: () => void
  showToast: (message: string, durationMs?: number) => void
}) {
  const t = useMobileTranslation()
  const { client, bot, tool, problem } = props
  const name = botToolAppName(tool.name)
  const [signingIn, setSigningIn] = useState(props.signInFirst)
  const [removing, setRemoving] = useState(false)
  const [readingProblem, setReadingProblem] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const signIn = useBotToolPhoneSignIn({
    client,
    botId: bot.id,
    tool,
    hostName: props.hostName,
    onSignedIn: () => {
      setSigningIn(false)
      // Only the check knows a tool its agent's CLI signs in to is signed in now.
      props.onChanged(tool.signIn === undefined)
      props.showToast(t('bots.tools.signedInTo', 'Signed in to {{app}}', { app: name }))
    }
  })
  const closeSignIn = () => {
    signIn.cancel()
    setSigningIn(false)
  }
  useBackClaim(() => {
    if (removing) {
      setRemoving(false)
    } else if (readingProblem && problem && problem.kind !== 'sign-in') {
      setReadingProblem(false)
    } else if (signingIn) {
      closeSignIn()
    } else {
      props.onBack()
    }
    return true
  })
  const face = botToolSignInFace(
    tool,
    problem,
    signIn.attempt !== null,
    signIn.failure,
    signIn.attempt?.finishing === true
  )
  // Its sign-in and its problem's detail slide in over the tool's page.
  const levelNode = (): ReactNode => {
    if (signingIn) {
      return (
        <MobileBotToolSignInPage
          app={name}
          hostName={props.hostName}
          signIn={signIn}
          disabled={!props.online}
          banner={props.banner}
          onClose={closeSignIn}
        />
      )
    }
    if (removing) {
      return (
        <ConfirmContent
          title={t('bots.tools.removeTitle', 'Remove {{app}}?', { app: name })}
          message={t(
            'bots.tools.removeNote',
            '{{bot}} can no longer use {{app}}. You can add it again any time.',
            { bot: bot.name, app: name }
          )}
          confirmLabel={t('bots.tools.remove', 'Remove')}
          destructive
          onCancel={() => setRemoving(false)}
          onConfirm={() => {
            setRemoving(false)
            if (!client) {
              return
            }
            setBusy(true)
            setError(null)
            void botToolRemove
              .request(client, { botId: bot.id, name: tool.name }, { failWhenDisconnected: true })
              .then((response) => {
                botToolRemove.interpret(response)
                props.onChanged(false)
                props.onBack()
              })
              .catch((caught: unknown) => {
                setBusy(false)
                setError(caught instanceof Error ? caught.message : String(caught))
              })
          }}
        />
      )
    }
    const trouble = !tool.keyMissing && problem && problem.kind !== 'sign-in' ? problem : undefined
    const troubleLabel =
      trouble?.kind === 'failed'
        ? t('bots.tools.wontStart', 'Won’t start')
        : t('bots.tools.unconfirmed', 'Not confirmed')
    const troubleText = botToolProblemText(trouble, t)
    // Orca's own sentence is the whole message: show it in full, with nothing to open.
    const ownWords = botToolProblemOwnWords(trouble) && troubleText !== undefined
    if (trouble && readingProblem) {
      return (
        <>
          <SheetHeader
            title={troubleLabel}
            subtitle={name}
            onBack={{ label: name, onPress: () => setReadingProblem(false) }}
          />
          <View className="mt-2 overflow-hidden rounded-lg bg-card px-4 py-3">
            <Text variant="mono" tone="muted" selectable>
              {troubleText}
            </Text>
          </View>
        </>
      )
    }
    const signInAction =
      botToolSignInActionLabel(face, t) ??
      (face === 'signed-in' ? t('bots.tools.face.signInAgain', 'Sign in again') : null)
    const agent = botAgentLabel(bot.agent)
    const app = BOT_MCP_APPS.find((entry) => entry.id === tool.name)
    const signInDetail = tool.signIn
      ? null
      : tool.remote
        ? problem?.kind === 'sign-in'
          ? t('bots.tools.signInMissing', '{{agent}} isn’t signed in', { agent })
          : t('bots.tools.signInHeld', 'Held by {{agent}}', { agent })
        : null
    const locked = busy || !props.online
    return (
      <>
        <SheetHeader
          title={name}
          subtitle={
            tool.keyMissing
              ? t('bots.tools.keyMissing', 'Saved key is missing')
              : face === 'update-needed'
                ? undefined
                : (botToolSignInLine(face, t, props.hostName) ?? undefined)
          }
          onBack={{ label: t('bots.tools.back', 'Back to Tools'), onPress: props.onBack }}
        />
        {props.banner}
        {face === 'update-needed' ? (
          <SettingsSection first>
            <HostUpdateNotice
              variant="row"
              hostName={props.hostName}
              feature={t(
                'bots.tools.signInNeedsNewerOrca',
                'Signing in to apps needs a newer version.'
              )}
            />
          </SettingsSection>
        ) : null}
        {trouble ? (
          <ListSection className="-mx-4" header={t('bots.tools.problem', 'Problem')} first>
            {ownWords ? (
              // The app's own words, whole: Paper's ListRow keeps a subtitle to two lines.
              <SettingsListRow
                key="problem"
                title={troubleLabel}
                subtitle={troubleText}
                wrapTitle
                subtitleLines={0}
                accessible
                accessibilityLabel={`${troubleLabel}, ${troubleText}`}
              />
            ) : (
              <ListRow
                key="problem"
                title={troubleLabel}
                subtitle={troubleText?.trim().split('\n')[0]}
                subtitleLines={1}
                navigates={troubleText !== undefined}
                onPress={troubleText === undefined ? undefined : () => setReadingProblem(true)}
              />
            )}
            <ListRow
              key="check"
              title={t('bots.tools.checkAgain', 'Check again')}
              disabled={locked || props.checking}
              onPress={props.onCheckAgain}
            />
          </ListSection>
        ) : null}
        <SettingsSection title={t('bots.tools.details', 'Details')} first={!trouble}>
          {app ? (
            <SettingsListRow
              key="uses"
              title={t('bots.tools.uses', 'Uses')}
              subtitle={botMcpAppLine(app, t)}
            />
          ) : null}
          <SettingsListRow
            key="address"
            title={
              /^https?:\/\//i.test(tool.detail)
                ? t('bots.tools.address', 'Address')
                : t('bots.tools.runs', 'Runs')
            }
            subtitle={tool.detail}
            subtitleMono
            subtitleLines={4}
          />
          <SettingsListRow
            key="people"
            title={t('bots.tools.people', 'People')}
            subtitle={t('bots.tools.peopleNote', 'Anyone who can ask {{bot}} can use it', {
              bot: bot.name
            })}
          />
          {signInDetail ? (
            <SettingsListRow
              key="sign-in"
              title={t('bots.tools.signInLabel', 'Sign-in')}
              subtitle={signInDetail}
            />
          ) : null}
        </SettingsSection>
        <ListSection className="-mx-4">
          {signInAction ? (
            <ListRow
              key="sign-in"
              title={signInAction}
              disabled={locked}
              onPress={() => setSigningIn(true)}
            />
          ) : null}
          <ListRow
            key="edit"
            title={t('bots.tools.edit', 'Edit')}
            navigates
            disabled={locked}
            onPress={props.onEdit}
          />
          <ListRow
            key="remove"
            title={t('bots.tools.removeNamed', 'Remove {{app}}', { app: name })}
            tone="destructive"
            disabled={locked}
            onPress={() => setRemoving(true)}
          />
        </ListSection>
        {error ? <SettingsNote error>{error}</SettingsNote> : null}
      </>
    )
  }
  return (
    <PushLevels
      level={signingIn ? 'sign-in' : readingProblem ? 'problem' : 'tool'}
      depth={signingIn || readingProblem ? 1 : 0}
    >
      {levelNode()}
    </PushLevels>
  )
}
