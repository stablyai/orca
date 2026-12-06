import { useLayoutEffect, useRef, useState } from 'react'
import type { TextInputInstance } from 'react-native'
import type { ConnectionPresentationModel } from '../../screen-state/use-mobile-tasks-connection-presentation'
import { useMobileTranslation } from '../../../i18n/use-mobile-translation'
import { Sheet } from '../../../ui/components/Sheet'
import { SheetHeader } from '../../../ui/components/sheet-header'
import { SheetForm } from '../../../ui/components/sheet-form'
import { TextField } from '../../../ui/components/TextField'
import { Banner } from '../../../ui/components/Banner'
import { Button } from '../../../ui/components/Button'
import { Text } from '../../../ui/components/Text'
import { View } from '../../../ui/primitives'
import { openExternalLink } from '../../../platform/external-links/external-link'
import { TrackerAccountDestinationError } from '../../task-list/tracker-account-host'
import { JiraConnectRefusedError } from './mobile-jira-operations'

const EMPTY_DRAFT = { siteUrl: '', email: '', apiToken: '' }

type JiraConnectDrawerModel = Pick<
  ConnectionPresentationModel,
  | 'client'
  | 'connectJiraAccount'
  | 'hostId'
  | 'jiraAccountBindingRef'
  | 'jiraConnectSupported'
  | 'setError'
  | 'setShowJiraConnect'
  | 'showJiraConnect'
  | 'taskUiReady'
>

export function renderMobileTasksJiraConnectDrawer(model: JiraConnectDrawerModel) {
  return <MobileTasksJiraConnectDrawer model={model} />
}

// Jira Cloud setup, a Paper form sheet like Connect Linear: Cancel · Connect Jira · Connect over site, email and token.
function MobileTasksJiraConnectDrawer({ model }: { model: JiraConnectDrawerModel }) {
  const {
    client,
    connectJiraAccount,
    hostId,
    jiraAccountBindingRef,
    jiraConnectSupported,
    setError: setScreenError,
    setShowJiraConnect,
    showJiraConnect,
    taskUiReady
  } = model
  const t = useMobileTranslation()
  const emailRef = useRef<TextInputInstance>(null)
  const tokenRef = useRef<TextInputInstance>(null)
  const attemptRef = useRef(0)
  const [draft, setDraft] = useState(EMPTY_DRAFT)
  const [connecting, setConnecting] = useState(false)
  const [error, setError] = useState('')
  const visible = taskUiReady && jiraConnectSupported && showJiraConnect
  // Discard typed credentials whenever the sheet hides, reopens, or switches paired-host context.
  const [drawerContext, setDrawerContext] = useState(() => ({ visible, hostId, client }))
  if (
    drawerContext.visible !== visible ||
    drawerContext.hostId !== hostId ||
    drawerContext.client !== client
  ) {
    setDrawerContext({ visible, hostId, client })
    setDraft(EMPTY_DRAFT)
    setError('')
    setConnecting(false)
  }
  useLayoutEffect(() => {
    attemptRef.current += 1
  }, [visible, hostId, client])
  const ready = Boolean(draft.siteUrl.trim() && draft.email.trim() && draft.apiToken.trim())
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
      await connectJiraAccount({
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
    } catch (err) {
      if (attemptRef.current !== attempt) {
        return
      }
      if (err instanceof TrackerAccountDestinationError && err.requiresReopen) {
        jiraAccountBindingRef.current = null
        setDraft(EMPTY_DRAFT)
        setError('')
        setShowJiraConnect(false)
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
            ? err.message
            : t('tasks.jiraConnect.failed', 'Connection failed')
      )
    } finally {
      if (attemptRef.current === attempt) {
        setConnecting(false)
      }
    }
  }
  return (
    <Sheet
      visible={visible}
      detent="large"
      dismissible={!connecting}
      onClose={close}
      header={
        <SheetHeader
          kind="form"
          title={t('tasks.jiraConnect.title', 'Connect Jira')}
          cancel={{ label: t('common.cancel', 'Cancel'), onPress: close, disabled: connecting }}
          confirm={{
            label: t('tasks.tasksCreateDrawers.connect', 'Connect'),
            onPress: () => void connect(),
            disabled: !ready || connecting
          }}
        />
      }
    >
      <SheetForm>
        <TextField
          key="site"
          label={t('tasks.filterSheet.site', 'Site')}
          value={draft.siteUrl}
          onChangeText={edit('siteUrl')}
          placeholder={t('tasks.jiraConnect.siteUrl', 'your-team.atlassian.net')}
          autoFocus
          autoCapitalize="none"
          autoCorrect={false}
          keyboardType="url"
          returnKeyType="next"
          disabled={connecting}
          onSubmitEditing={() => emailRef.current?.focus()}
        />
        <TextField
          key="email"
          label={t('tasks.jiraConnect.email', 'Atlassian email')}
          inputRef={emailRef}
          value={draft.email}
          onChangeText={edit('email')}
          autoCapitalize="none"
          autoCorrect={false}
          keyboardType="email-address"
          textContentType="emailAddress"
          returnKeyType="next"
          disabled={connecting}
          onSubmitEditing={() => tokenRef.current?.focus()}
        />
        <TextField
          key="token"
          label={t('tasks.jiraConnect.apiToken', 'API token')}
          inputRef={tokenRef}
          value={draft.apiToken}
          onChangeText={edit('apiToken')}
          autoCapitalize="none"
          autoCorrect={false}
          secureTextEntry
          returnKeyType="done"
          disabled={connecting}
          onSubmitEditing={() => void connect()}
        />
        {error ? (
          // The refusal isn't one field's fault, so it reads as a banner over the form's foot.
          <Banner tone="danger" title={error} />
        ) : (
          <Text variant="footnote" tone="muted">
            {t(
              'tasks.jiraConnect.storageHint',
              'Your token is stored on this host, encrypted where its OS supports it.'
            )}
          </Text>
        )}
        <View className="items-start">
          <Button
            variant="tertiary"
            size="sm"
            label={t('tasks.jiraConnect.createToken', 'Create an API token')}
            onPress={() =>
              void openExternalLink('https://id.atlassian.com/manage-profile/security/api-tokens')
            }
          />
        </View>
      </SheetForm>
    </Sheet>
  )
}
