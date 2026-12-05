import { isMobileMethodUnavailableError } from '../../transport/rpc/mobile-method-unavailable'
import { RpcRefusedError } from '../../transport/rpc/rpc-refused-error'
import { useCallback, useEffect, useRef, useState } from 'react'
import { Text, View } from 'react-native'
import { Copy, RefreshCw, Share } from 'lucide-react-native'
import type { ArtifactWriteRequest } from '../../../../src/shared/artifacts/artifacts'
import { BottomDrawer } from '../../components/bottom-drawer/BottomDrawer'
import { SheetHeader } from '../../components/nav-bar/SheetHeader'
import { SheetPrimaryButton } from '../../components/sheets/SheetPrimaryButton'
import { SheetSecondaryButton } from '../../components/sheets/SheetSecondaryButton'
import { SettingsNote } from '../../settings/settings-screen-frame'
import { useClipboardWriter } from '../../platform/clipboard/clipboard'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import { spacing, type } from '../../theme/mobile-theme'
import type { UnvalidatedRpcRequestPort } from '../../transport/rpc/unvalidated-rpc-request-port'
import {
  MobileArtifactAccountError,
  publishMobileDocumentArtifact,
  readMobileArtifactLink
} from './mobile-document-artifact-operations'

type Props = {
  client: UnvalidatedRpcRequestPort | null
  request: ArtifactWriteRequest
  onClose: () => void
  showToast: (text: string) => void
}
export function MobileDocumentArtifactSheet(props: Props) {
  return (
    <BottomDrawer visible onClose={props.onClose}>
      <ArtifactContent {...props} />
    </BottomDrawer>
  )
}
function ArtifactContent({ client, request, onClose, showToast }: Props) {
  const t = useMobileTranslation()
  const colors = useMobileColors()
  const clipboard = useClipboardWriter()
  const [link, setLink] = useState<string | null>(null)
  const [busy, setBusy] = useState<'lookup' | 'publish' | null>('lookup')
  const [error, setError] = useState<string | null>(null)
  const [revision, setRevision] = useState(0)
  const current = useRef(true)
  const publishing = useRef(false)
  const errorMessage = useCallback(
    (cause: unknown) =>
      cause instanceof MobileArtifactAccountError && cause.status === 'unconfigured'
        ? cause.message ||
          t(
            'files.documentSharing.configureHost',
            'Configure Orca Cloud on the connected computer, then try again.'
          )
        : cause instanceof MobileArtifactAccountError
          ? t(
              'files.documentSharing.signIn',
              'Sign in to Orca on the connected computer, then try again.'
            )
          : cause instanceof Error &&
              /artifact_sharing_disabled|sharing.*disabled|sharing.*turned off/i.test(cause.message)
            ? t(
                'files.documentSharing.enableSharing',
                'Artifact sharing is disabled on the connected computer. Check its Artifacts settings.'
              )
            : (cause instanceof RpcRefusedError &&
                  isMobileMethodUnavailableError(cause.code, cause.message)) ||
                (cause instanceof Error &&
                  /method_not_found|unknown method|not allowed/i.test(cause.message))
              ? t(
                  'files.documentSharing.updateHost',
                  'Update Orca on the connected computer to share document links.'
                )
              : cause instanceof Error &&
                  /too.big|too.large|oversized|frame.*cap|exceeds.*limit/i.test(cause.message)
                ? t(
                    'files.documentSharing.tooLarge',
                    'This document is too large to publish from the phone. Share the file instead.'
                  )
                : t('files.documentSharing.failed', 'Could not share this artifact. Try again.'),
    [t]
  )
  useEffect(() => {
    current.current = true
    let active = true
    setBusy('lookup')
    if (!client) {
      setBusy(null)
      return () => {
        current.current = false
      }
    }
    void readMobileArtifactLink(client, request.sourceKey)
      .then(
        (url) => {
          if (active) {
            setLink(url)
            setError(null)
          }
        },
        (cause: unknown) => {
          if (active) {
            setError(errorMessage(cause))
          }
        }
      )
      .finally(() => {
        if (active) {
          setBusy(null)
        }
      })
    return () => {
      active = false
      current.current = false
    }
  }, [client, errorMessage, request.sourceKey, revision])
  const publish = async () => {
    if (!client || publishing.current) {
      return
    }
    publishing.current = true
    setBusy('publish')
    setError(null)
    try {
      const url = await publishMobileDocumentArtifact(client, request)
      if (current.current) {
        setLink(url)
      }
    } catch (cause) {
      if (current.current) {
        setError(errorMessage(cause))
      }
    } finally {
      publishing.current = false
      if (current.current) {
        setBusy(null)
      }
    }
  }
  const copyLink = async () => {
    if (!link || !client || publishing.current) {
      return
    }
    publishing.current = true
    setBusy('lookup')
    setError(null)
    try {
      const fresh = await readMobileArtifactLink(client, request.sourceKey)
      if (!current.current) {
        return
      }
      setLink(fresh)
      if (fresh) {
        await clipboard.writeText(fresh)
        if (current.current) {
          showToast(t('files.documentSharing.linkCopied', 'Link copied'))
        }
      }
    } catch (cause) {
      if (current.current) {
        setError(errorMessage(cause))
      }
    } finally {
      publishing.current = false
      if (current.current) {
        setBusy(null)
      }
    }
  }

  return (
    <View style={{ gap: spacing.md }}>
      <SheetHeader
        title={t('files.documentSharing.artifact', 'Share as artifact')}
        subtitle={request.fileName}
        trailing={{ label: t('common.done', 'Done'), onPress: onClose }}
      />
      <SettingsNote>
        {t(
          'files.documentSharing.publicNotice',
          'Anyone with the link can view this document. A shared copy is uploaded only when you generate or update the link.'
        )}
      </SettingsNote>
      {link ? (
        <Text
          selectable
          style={{ ...type.footnote, color: colors.textSecondary, paddingHorizontal: spacing.lg }}
        >
          {link}
        </Text>
      ) : null}
      {error ? <SettingsNote error>{error}</SettingsNote> : null}
      {link ? (
        <SheetPrimaryButton
          label={t('files.documentSharing.copyLink', 'Copy link')}
          icon={Copy}
          disabled={busy !== null}
          onPress={() => void copyLink()}
        />
      ) : null}
      {error ? (
        <SheetSecondaryButton
          label={t('common.retry', 'Retry')}
          disabled={busy !== null}
          onPress={() => setRevision((value) => value + 1)}
        />
      ) : null}
      {link ? (
        <SheetSecondaryButton
          label={t('files.documentSharing.updateCopy', 'Update shared copy')}
          icon={RefreshCw}
          busy={busy === 'publish'}
          disabled={busy !== null}
          onPress={() => void publish()}
        />
      ) : (
        <SheetPrimaryButton
          label={t('files.documentSharing.generateLink', 'Generate public link')}
          icon={Share}
          busy={busy !== null}
          disabled={busy !== null || client === null || error !== null}
          onPress={() => void publish()}
        />
      )}
    </View>
  )
}
