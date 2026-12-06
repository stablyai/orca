// Sign in to Claude or Codex on the paired computer, as bot import's numbered steps: open the page
// in the phone's browser, then paste its code back (Claude) or enter the shown code there (Codex).
// The desktop's HostAccountSignInPrompt.
import { useState } from 'react'
import { ArrowUpRight, CircleAlert, Copy } from 'lucide-react-native'
import {
  isHostAccountSignInPage,
  type HostAccountSignInProvider
} from '../../../../src/shared/agent-accounts/host-account-sign-in-types'
import { TextField } from '../../components/composer-input/TextField'
import { MobileStateView } from '../../components/feedback/MobileStateView'
import { ListStepMark } from '../../components/list/ListStepMark'
import { SheetHeader } from '../../components/nav-bar/SheetHeader'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { useClipboardWriter } from '../../platform/clipboard/clipboard'
import { openExternalLink } from '../../platform/external-links/external-link'
import { Button } from '../../ui/components/Button'
import { EmptyState } from '../../ui/components/EmptyState'
import { ListRow } from '../../ui/components/ListRow'
import { ListSection } from '../../ui/components/ListSection'
import { Spinner } from '../../ui/components/Progress'
import { Sheet } from '../../ui/components/Sheet'
import { Text } from '../../ui/components/Text'
import { Icon } from '../../ui/icon'
import { View } from '../../ui/primitives'
import { useUiColors } from '../../ui/theme/use-ui-colors'
import { AccountRow } from '../account-row'
import type { HostAccountSignInTarget, HostAccountSignInView } from './use-host-account-sign-in'

// The host takes codes up to this long, as the desktop's field does.
const CODE_MAX_LENGTH = 4_096

export function MobileHostAccountSignInSheet(props: {
  target: HostAccountSignInTarget | null
  open: boolean
  view: HostAccountSignInView
  hostName: string
  onCancel: () => void
  onRetry: (target: HostAccountSignInTarget) => void
  submitCode: (code: string) => Promise<void>
}) {
  const t = useMobileTranslation()
  const { target, view } = props
  const shown: HostAccountSignInProvider = target?.provider ?? 'claude'
  const status = view.kind === 'running' ? view.status : null
  const prompt =
    status?.phase === 'waiting' || status?.phase === 'verifying' ? status.prompt : undefined
  // Only the provider's own sign-in page is ever opened.
  const url = prompt && isHostAccountSignInPage(shown, prompt.url) ? prompt.url : null
  return (
    <Sheet
      visible={props.open}
      onClose={props.onCancel}
      detent="large"
      header={
        // Kept: ui SheetHeader has no subtitle for the computer the login is saved on.
        <SheetHeader
          title={
            shown === 'claude'
              ? t('accounts.hostSignIn.titleClaude', 'Sign in to Claude')
              : t('accounts.hostSignIn.titleCodex', 'Sign in to Codex')
          }
          subtitle={t('accounts.hostSignIn.savedOn', 'Saved on {{host}}', {
            host: props.hostName
          })}
          leading={{ label: t('common.cancel', 'Cancel'), onPress: props.onCancel }}
        />
      }
    >
      {view.kind === 'failed' ? (
        <EmptyState
          className="py-8"
          icon={CircleAlert}
          title={view.error}
          action={
            target
              ? {
                  label:
                    shown === 'codex'
                      ? t('accounts.hostSignIn.newCode', 'Get a new code')
                      : t('accounts.hostSignIn.tryAgain', 'Try again'),
                  onPress: () => props.onRetry(target)
                }
              : undefined
          }
        />
      ) : !url || !status ? (
        <MobileStateView
          loading
          title={t('accounts.hostSignIn.starting', 'Starting sign-in on {{host}}…', {
            host: props.hostName
          })}
        />
      ) : prompt?.needsCode ? (
        <PastedCodeSteps
          key={status.flowId}
          url={url}
          verifying={status.phase === 'verifying'}
          submitCode={props.submitCode}
        />
      ) : (
        <DeviceCodeSteps key={status.flowId} url={url} userCode={prompt?.userCode ?? null} />
      )}
    </Sheet>
  )
}

function OpenPageRow(props: { n: number; opened: boolean; url: string; onOpened: () => void }) {
  const t = useMobileTranslation()
  const colors = useUiColors()
  return (
    // AccountRow, not ListRow: the row opens a page, so it keeps the link role.
    <AccountRow
      leading={<ListStepMark n={props.n} done={props.opened} />}
      title={t('accounts.hostSignIn.openPage', 'Open the sign-in page')}
      accessory={<Icon icon={ArrowUpRight} size={20} color={colors.faintForeground} />}
      accessibilityRole="link"
      onPress={() => {
        // Ticked only once the phone's browser took the page; a refused open leaves step 1 to retry.
        void openExternalLink(props.url).then((opened) => opened && props.onOpened())
      }}
    />
  )
}

function CopyRow(props: { label: string; text: string }) {
  const t = useMobileTranslation()
  const clipboard = useClipboardWriter()
  const [copied, setCopied] = useState(false)
  return (
    <ListRow
      leading={{ kind: 'icon', icon: Copy }}
      title={copied ? t('accounts.hostSignIn.copied', 'Copied') : props.label}
      onPress={() =>
        void clipboard.writeText(props.text).then(
          () => setCopied(true),
          () => undefined
        )
      }
    />
  )
}

/** Claude: the page shows a code after sign-in, which comes back here. */
function PastedCodeSteps(props: {
  url: string
  verifying: boolean
  submitCode: (code: string) => Promise<void>
}) {
  const t = useMobileTranslation()
  const [opened, setOpened] = useState(false)
  const [code, setCode] = useState('')
  const [sending, setSending] = useState(false)
  const [refusal, setRefusal] = useState<string | null>(null)
  const trimmed = code.trim()
  const busy = sending || props.verifying
  const submit = () => {
    if (!trimmed || busy) {
      return
    }
    setSending(true)
    setRefusal(null)
    props
      .submitCode(trimmed)
      .catch((error: unknown) => setRefusal(error instanceof Error ? error.message : String(error)))
      .finally(() => setSending(false))
  }
  return (
    <>
      <ListSection variant="plain" first>
        <OpenPageRow
          key="open"
          n={1}
          opened={opened}
          url={props.url}
          onOpened={() => setOpened(true)}
        />
        <CopyRow
          key="copy"
          label={t('accounts.hostSignIn.copyLink', 'Copy link')}
          text={props.url}
        />
        <ListRow
          key="paste"
          leading={{
            kind: 'custom',
            node: <ListStepMark n={2} done={props.verifying} />,
            width: 24
          }}
          title={t('accounts.hostSignIn.pasteStep', 'Paste the code')}
        />
      </ListSection>
      {/* Kept: ui TextField has no monospace face and always draws a visible label. */}
      <View className="px-4 pt-6">
        <TextField
          key="code"
          value={code}
          onChangeText={(text) => {
            setCode(text)
            setRefusal(null)
          }}
          placeholder={t('accounts.hostSignIn.codePlaceholder', 'Code from the page')}
          accessibilityLabel={t('accounts.hostSignIn.pasteStep', 'Paste the code')}
          monospace
          maxLength={CODE_MAX_LENGTH}
          autoCapitalize="none"
          autoCorrect={false}
          editable={!busy}
          returnKeyType="go"
          onSubmitEditing={submit}
        />
      </View>
      {refusal ? (
        <View className="px-8 pt-2">
          <Text variant="footnote" tone="danger">
            {refusal}
          </Text>
        </View>
      ) : null}
      <View className="px-4 py-3">
        <Button
          size="lg"
          label={t('accounts.hostSignIn.continue', 'Continue')}
          loadingLabel={t('accounts.hostSignIn.signingIn', 'Signing in…')}
          loading={busy}
          disabled={!trimmed}
          onPress={submit}
        />
      </View>
    </>
  )
}

/** Codex: the page takes the shown code, and the computer hears when it's done. */
function DeviceCodeSteps(props: { url: string; userCode: string | null }) {
  const t = useMobileTranslation()
  const [opened, setOpened] = useState(false)
  return (
    <>
      <ListSection variant="plain" first>
        <OpenPageRow
          key="open"
          n={1}
          opened={opened}
          url={props.url}
          onOpened={() => setOpened(true)}
        />
        {props.userCode ? (
          <ListRow
            key="enter"
            leading={{ kind: 'custom', node: <ListStepMark n={2} done={false} />, width: 24 }}
            title={t('accounts.hostSignIn.enterCodeStep', 'Enter this code')}
          />
        ) : null}
        {props.userCode ? (
          <View key="code" className="py-4">
            <Text selectable variant="display" className="text-center font-mono">
              {props.userCode}
            </Text>
          </View>
        ) : null}
        {props.userCode ? (
          <CopyRow
            key="copy"
            label={t('accounts.hostSignIn.copyCode', 'Copy code')}
            text={props.userCode}
          />
        ) : null}
      </ListSection>
      <View className="py-3">
        <Spinner
          label={t('accounts.hostSignIn.waitingForPage', 'Waiting for you to finish on the page')}
        />
      </View>
    </>
  )
}
