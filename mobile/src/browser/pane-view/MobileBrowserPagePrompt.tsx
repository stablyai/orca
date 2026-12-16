import { useState } from 'react'
import { Text, View } from 'react-native'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { TextField } from '../../components/composer-input/TextField'
import { ConfirmModal } from '../../components/sheets/ConfirmModal'
import { useLastShownData } from '../../query/use-last-shown-data'
import { BROWSER_SITE_PERMISSION_LOCAL_FILES_ORIGIN } from '../../../../src/shared/browser/site-settings/browser-site-permission'
import type { MobileBrowserPagePromptState } from '../page-interaction/use-mobile-browser-page-prompts'
import {
  mobileBrowserPermissionLine,
  mobileBrowserSiteName
} from './mobile-browser-page-prompt-copy'
import { mobileBrowserPaneStylesSheet as stylesSheet } from './mobile-browser-pane-styles'
import { useThemedStyles } from '../../theme/themed-styles'

type Translate = ReturnType<typeof useMobileTranslation>

/** Title, lines and buttons for one prompt, worded as the desktop's dialog. */
function promptCopy(state: MobileBrowserPagePromptState, t: Translate) {
  const { request } = state
  switch (request.kind) {
    case 'cookie-import': {
      const { action, sites, moreSiteCount, sourceLabel } = request.details
      const total = sites.length + (moreSiteCount ?? 0)
      const single = total === 1 ? sites[0] : null
      const siteList =
        moreSiteCount && moreSiteCount > 0
          ? `${sites.join(', ')} +${moreSiteCount}`
          : sites.join(', ')
      return {
        title: single
          ? t(
              'browser.pagePrompt.cookieImportTitleSingle',
              'An agent wants your {{site}} sign-in',
              {
                site: single
              }
            )
          : t(
              'browser.pagePrompt.cookieImportTitleMany',
              'An agent wants sign-ins for {{count}} sites',
              { count: total }
            ),
        lines: [
          action === 'refresh'
            ? t(
                'browser.pagePrompt.cookieRefreshDescription',
                "Refresh {{sites}} cookies from {{source}} into this profile. Other sites aren't touched.",
                { sites: single ?? siteList, source: sourceLabel }
              )
            : t(
                'browser.pagePrompt.cookieImportDescription',
                "Import {{sites}} cookies from {{source}} into this profile. Other sites aren't touched.",
                { sites: single ?? siteList, source: sourceLabel }
              )
        ],
        cancel: t('browser.pagePrompt.dontAllow', "Don't allow"),
        confirm:
          action === 'refresh'
            ? t('browser.pagePrompt.refresh', 'Refresh')
            : t('browser.pagePrompt.import', 'Import')
      }
    }
    case 'site-permission': {
      const { origin, permissions } = request.details
      return {
        title:
          origin === BROWSER_SITE_PERMISSION_LOCAL_FILES_ORIGIN
            ? t(
                'browser.pagePrompt.fileTitle',
                'All local files in this browser share these permissions on the host computer'
              )
            : t(
                'browser.pagePrompt.permissionTitle',
                'On the computer running this page, {{site}} wants to:',
                {
                  site: mobileBrowserSiteName(origin, t)
                }
              ),
        lines: permissions.map((permission) => mobileBrowserPermissionLine(permission, t)),
        cancel: t('browser.pagePrompt.block', 'Block'),
        confirm: t('browser.pagePrompt.allow', 'Allow')
      }
    }
    case 'http-auth': {
      const { origin, retry } = request.details
      return {
        title: t('browser.pagePrompt.signInTitle', 'Sign in'),
        lines: [
          t(
            'browser.pagePrompt.signInDescription',
            '{{origin}} is asking for a username and password.',
            {
              origin
            }
          ),
          ...(origin.startsWith('http:')
            ? [
                t(
                  'browser.pagePrompt.signInInsecure',
                  'The computer running this page has an unencrypted connection to this site.'
                )
              ]
            : []),
          ...(retry
            ? [t('browser.pagePrompt.signInRetry', "That username or password didn't work.")]
            : [])
        ],
        cancel: t('common.cancel', 'Cancel'),
        confirm: t('browser.pagePrompt.signIn', 'Sign in')
      }
    }
    case 'external-app': {
      const { origin, scheme } = request.details
      return {
        title: t('browser.pagePrompt.openLinkTitle', 'Open this {{scheme}} link on this device?', {
          scheme
        }),
        lines: [
          origin
            ? t(
                'browser.pagePrompt.openLinkDescription',
                '{{origin}} wants to open another app on this device.',
                {
                  origin
                }
              )
            : t(
                'browser.pagePrompt.openLinkAnonymous',
                'A page in the browser wants to open another app on this device.'
              )
        ],
        cancel: t('common.cancel', 'Cancel'),
        confirm: t('browser.pagePrompt.openLink', 'Open link')
      }
    }
  }
}

/** The streamed page's permission, sign-in or open-app prompt, as the app's confirm sheet. */
export function MobileBrowserPagePrompt({
  prompt,
  answer
}: {
  prompt: MobileBrowserPagePromptState | null
  answer: (value: unknown) => Promise<void>
}) {
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  // Kept through the sheet's close, after the host has taken the answer.
  const shown = useLastShownData(prompt ?? undefined, null)
  // A new sign-in prompt starts with empty fields.
  const [fieldsFor, setFieldsFor] = useState<string | null>(null)
  if (shown && shown.request.requestId !== fieldsFor) {
    setFieldsFor(shown.request.requestId)
    setUsername('')
    setPassword('')
  }
  if (!shown) {
    return null
  }
  const { kind } = shown.request
  const copy = promptCopy(shown, t)
  const respond = (value: unknown) => {
    if (prompt !== null && !shown.pending) {
      void answer(value)
    }
  }
  const accept = () =>
    respond(
      kind === 'site-permission' || kind === 'cookie-import'
        ? 'allow'
        : kind === 'http-auth'
          ? { username, password }
          : true
    )
  // Block is remembered for the site, as on the desktop; Cancel only declines this time.
  const decline = () =>
    respond(kind === 'site-permission' ? 'block' : kind === 'cookie-import' ? 'deny' : null)
  const [message, ...moreLines] = copy.lines
  return (
    <ConfirmModal
      visible={prompt !== null}
      // Only an answer closes it, so the page is never left waiting behind nothing.
      dismissible={false}
      title={copy.title}
      message={message}
      details={
        <>
          {moreLines.map((line) => (
            <Text key={line} style={styles.promptLine}>
              {line}
            </Text>
          ))}
          {kind === 'http-auth' ? (
            <View style={styles.promptFields}>
              <TextField
                value={username}
                onChangeText={setUsername}
                placeholder={t('browser.pagePrompt.username', 'Username')}
                accessibilityLabel={t('browser.pagePrompt.username', 'Username')}
                autoCapitalize="none"
                autoCorrect={false}
                autoComplete="username"
                autoFocus
                editable={!shown.pending}
              />
              <TextField
                value={password}
                onChangeText={setPassword}
                placeholder={t('browser.pagePrompt.password', 'Password')}
                accessibilityLabel={t('browser.pagePrompt.password', 'Password')}
                autoCapitalize="none"
                autoCorrect={false}
                autoComplete="current-password"
                secureTextEntry
                editable={!shown.pending}
                onSubmitEditing={accept}
              />
            </View>
          ) : null}
          {shown.error ? <Text style={styles.dialogError}>{shown.error}</Text> : null}
        </>
      }
      confirmLabel={copy.confirm}
      cancelLabel={copy.cancel}
      onConfirm={accept}
      onCancelPress={decline}
      onCancel={() => {}}
    />
  )
}
