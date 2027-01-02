import { useLayoutEffect, useRef, useState } from 'react'
import type { TextInputInstance } from 'react-native'
import type { ConnectionPresentationModel } from '../../screen-state/use-mobile-tasks-connection-presentation'
import { useMobileTranslation } from '../../../i18n/use-mobile-translation'
import { ConfirmModal } from '../../../components/sheets/ConfirmModal'
import { MobileDictationStatusAnnouncement } from '../../../dictation/MobileDictationStatusAnnouncement'
import { useAccessibilityAnnouncer } from '../../../platform/accessibility/accessibility-announcer'
import type { JiraRefreshOutcome } from './jira-mobile-connection'
import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'
import { BottomDrawer } from '../../../components/bottom-drawer/BottomDrawer'
import { groupFieldStylesSheet } from '../../../components/composer-input/composer-input-styles'
import { TextField } from '../../../components/composer-input/TextField'
import { ListGroup, ListRow } from '../../../components/list/ListGroup'
import { SheetHeader } from '../../../components/nav-bar/SheetHeader'
import { loadErrorLine } from '../../../components/feedback/load-error-description'
import { RouteOfflineBanner } from '../../../components/host-connection/RouteOfflineBanner'
import { SettingsNote, SettingsSection } from '../../../settings/settings-screen-frame'
import { openExternalLink } from '../../../platform/external-links/external-link'
import { useThemedStyles } from '../../../theme/themed-styles'
import { TrackerAccountDestinationError } from '../../task-list/tracker-account-host'
import { JiraConnectRefusedError } from './mobile-jira-operations'

const EMPTY_DRAFT = { siteUrl: '', email: '', apiToken: '' }

type JiraConnectDrawerModel = Pick<
  ConnectionPresentationModel,
  | 'client'
  | 'connectJiraAccount'
  | 'refreshJiraConnection'
  | 'hostId'
  | 'jiraAccountBindingRef'
  | 'setError'
  | 'setShowFilterSheet'
  | 'setShowJiraConnect'
  | 'showJiraConnect'
  | 'taskUiReady'
>

export function renderMobileTasksJiraConnectDrawer(model: JiraConnectDrawerModel) {
  return <MobileTasksJiraConnectDrawer model={model} />
}

// Jira Cloud setup, drawn like Connect Linear: Cancel · Connect Jira · Connect over site, email and token.
function MobileTasksJiraConnectDrawer({ model }: { model: JiraConnectDrawerModel }) {
  const {
    client,
    connectJiraAccount,
    refreshJiraConnection,
    hostId,
    jiraAccountBindingRef,
    setError: setScreenError,
    setShowFilterSheet,
    setShowJiraConnect,
    showJiraConnect,
    taskUiReady
  } = model
  const t = useMobileTranslation()
  const groupFieldStyles = useThemedStyles(groupFieldStylesSheet)
  const emailRef = useRef<TextInputInstance>(null)
  const tokenRef = useRef<TextInputInstance>(null)
  const attemptRef = useRef(0)
  const [draft, setDraft] = useState(EMPTY_DRAFT)
  const [connecting, setConnecting] = useState(false)
  const [error, setError] = useState('')
  const [savedTarget, setSavedTarget] = useState<RpcClient | null>(null)
  const visible = showJiraConnect
  // Discard typed credentials whenever the sheet hides, reopens, or switches paired host. A reconnect keeps them.
  const [drawerContext, setDrawerContext] = useState(() => ({ visible, hostId, client }))
  const hostChanged = drawerContext.hostId !== hostId
  const clientChanged = drawerContext.client !== client
  if (drawerContext.visible !== visible || hostChanged || clientChanged) {
    if (visible || hostChanged || clientChanged) {
      setSavedTarget(null)
    }
    setDrawerContext({ visible, hostId, client })
    if (drawerContext.visible !== visible || hostChanged) {
      setDraft(EMPTY_DRAFT)
    }
    setError('')
    setConnecting(false)
  }
  useLayoutEffect(() => {
    return () => {
      attemptRef.current += 1
    }
  }, [visible, hostId, client])
  const ready =
    taskUiReady && Boolean(draft.siteUrl.trim() && draft.email.trim() && draft.apiToken.trim())
  const dirty =
    draft.siteUrl.trim() !== '' || draft.email.trim() !== '' || draft.apiToken.trim() !== ''
  const close = () => {
    if (!connecting) {
      jiraAccountBindingRef.current = null
      setDraft(EMPTY_DRAFT)
      setError('')
      setShowJiraConnect(false)
    }
  }
  const edit = (field: keyof typeof EMPTY_DRAFT) => (next: string) => {
    setDraft((current) => ({ ...current, [field]: next }))
    setError('')
  }
  const connect = async () => {
    if (!ready || connecting) {
      return
    }
    const attempt = ++attemptRef.current
    setConnecting(true)
    setError('')
    try {
      const outcome = await connectJiraAccount({
        siteUrl: draft.siteUrl.trim(),
        email: draft.email.trim(),
        apiToken: draft.apiToken.trim()
      })
      if (attemptRef.current !== attempt) {
        return
      }
      jiraAccountBindingRef.current = null
      setDraft(EMPTY_DRAFT)
      setShowJiraConnect(false)
      if (outcome?.kind === 'saved-refresh-failed') {
        setSavedTarget(outcome.target)
      }
    } catch (err) {
      if (attemptRef.current !== attempt) {
        return
      }
      if (err instanceof TrackerAccountDestinationError && err.requiresReopen) {
        jiraAccountBindingRef.current = null
        setDraft(EMPTY_DRAFT)
        setError('')
        setShowJiraConnect(false)
        setShowFilterSheet(false)
        setScreenError(err.message)
        return
      }
      setError(
        err instanceof JiraConnectRefusedError
          ? t(
              'tasks.jiraConnect.serverNeedsUpdate',
              'This server needs an Orca update first. Connect Jira in Orca desktop instead.'
            )
          : err instanceof Error && err.message
            ? loadErrorLine(err, t)
            : t('tasks.jiraConnect.failed', 'Connection failed')
      )
    } finally {
      if (attemptRef.current === attempt) {
        setConnecting(false)
      }
    }
  }
  if (savedTarget && !visible) {
    return (
      <JiraSavedNotice
        check={() => refreshJiraConnection(savedTarget, 'retry')}
        dismiss={() => setSavedTarget(null)}
      />
    )
  }
  return (
    <BottomDrawer visible={visible} dismissible={!connecting && !dirty} onClose={close}>
      <SheetHeader
        title={t('tasks.jiraConnect.title', 'Connect Jira')}
        leading={{
          label: t('common.cancel', 'Cancel'),
          symbol: 'close',
          onPress: close,
          disabled: connecting
        }}
        trailing={{
          label: t('tasks.tasksCreateDrawers.connect', 'Connect'),
          onPress: () => void connect(),
          disabled: !ready,
          busy: connecting
        }}
      />
      <RouteOfflineBanner />
      <ListGroup style={groupFieldStyles.underHeader}>
        <TextField
          key="site"
          value={draft.siteUrl}
          onChangeText={edit('siteUrl')}
          placeholder={t('tasks.jiraConnect.siteUrl', 'your-team.atlassian.net')}
          autoFocus
          autoCapitalize="none"
          autoCorrect={false}
          keyboardType="url"
          returnKeyType="next"
          editable={!connecting}
          onSubmitEditing={() => emailRef.current?.focus()}
          style={groupFieldStyles.line}
        />
        <TextField
          key="email"
          inputRef={emailRef}
          value={draft.email}
          onChangeText={edit('email')}
          placeholder={t('tasks.jiraConnect.email', 'Atlassian email')}
          autoCapitalize="none"
          autoCorrect={false}
          keyboardType="email-address"
          textContentType="emailAddress"
          returnKeyType="next"
          editable={!connecting}
          onSubmitEditing={() => tokenRef.current?.focus()}
          style={groupFieldStyles.line}
        />
        <TextField
          key="token"
          inputRef={tokenRef}
          value={draft.apiToken}
          onChangeText={edit('apiToken')}
          placeholder={t('tasks.jiraConnect.apiToken', 'API token')}
          autoCapitalize="none"
          autoCorrect={false}
          secureTextEntry
          returnKeyType="done"
          editable={!connecting}
          onSubmitEditing={() => void connect()}
          style={groupFieldStyles.line}
        />
      </ListGroup>
      {error ? (
        <SettingsNote error>{error}</SettingsNote>
      ) : (
        <SettingsNote>
          {t(
            'tasks.jiraConnect.tasksComputerStorageHint',
            'Your token is stored on the computer Orca uses for Tasks.'
          )}
        </SettingsNote>
      )}
      <SettingsSection>
        <ListRow
          title={t('tasks.jiraConnect.createToken', 'Create an API token')}
          accent
          accessibilityRole="link"
          onPress={() =>
            void openExternalLink('https://id.atlassian.com/manage-profile/security/api-tokens')
          }
        />
      </SettingsSection>
    </BottomDrawer>
  )
}

type JiraSavedNoticeProps = { check: () => Promise<JiraRefreshOutcome>; dismiss: () => void }

function JiraSavedNotice({ check, dismiss }: JiraSavedNoticeProps) {
  const t = useMobileTranslation()
  const announce = useAccessibilityAnnouncer()
  const [liveText, setLiveText] = useState({ text: '', id: 0 })
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<'moved' | 'unavailable' | null>(null)
  const current = useRef(true)
  useLayoutEffect(() => {
    current.current = true
    return () => {
      current.current = false
    }
  }, [])
  const problemText = {
    moved: t(
      'tasks.jiraConnect.savedTargetMoved',
      'Jira is saved, but Tasks now uses another computer.'
    ),
    unavailable: t('tasks.jiraConnect.refreshStillFailed', "Still couldn't refresh Jira.")
  }
  const retry = async () => {
    setBusy(true)
    const outcome = await check().catch(() => 'unavailable' as const)
    if (!current.current) {
      return
    }
    if (outcome === 'refreshed') {
      dismiss()
      return
    }
    setBusy(false)
    setProblem(outcome)
    // Said on every try: a second failure leaves the words on screen unchanged.
    const text = problemText[outcome]
    if (!(await announce(text)) && current.current) {
      setLiveText(({ id }) => ({ text, id: id + 1 }))
    }
  }
  const done = t('common.done', 'Done')
  const moved = problem === 'moved'
  const firstText = t('tasks.jiraConnect.refreshFailed', "Couldn't refresh Jira yet.")
  return (
    <ConfirmModal
      visible
      title={t('tasks.jiraConnect.savedTitle', 'Jira account saved')}
      message={problem ? problemText[problem] : firstText}
      details={<MobileDictationStatusAnnouncement liveText={liveText} />}
      confirmLabel={moved ? done : t('components.jiraConnectPrompt.checkAgain', 'Check again')}
      cancelLabel={moved ? null : done}
      confirmInSheet={{ ready: true, busy }}
      onCancel={dismiss}
      onConfirm={moved ? dismiss : () => void retry()}
    />
  )
}
