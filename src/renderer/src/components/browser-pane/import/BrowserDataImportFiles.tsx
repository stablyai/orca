import { useEffect, useRef, useState } from 'react'
import { FileText, LockKeyhole } from 'lucide-react'
import { useMountedRef } from '@/hooks/useMountedRef'
import { useTranslate } from '@/i18n/use-translate'
import { appStoreActions } from '@/store/actions'
import { emitBrowserCookieImportToast } from '@/lib/browser/cookies/browser-cookie-import-toast'
import { browserCookieImportFailureText } from '@/lib/browser/cookies/browser-cookie-import-error-copy'
import type { BrowserImportRun } from '@/lib/browser/cookies/browser-data-import-model'
import type {
  BrowserImportFile,
  BrowserImportFileKind
} from '#shared/browser/import/browser-data-import-types'
import type { BrowserDataImportDialogProps } from './BrowserDataImportDialog'
import type { BrowserImportSources } from './use-browser-import-sources'
import { ImportNote, SourceRow } from './BrowserImportLayout'

export function useBrowserImportFiles(
  { profileId, pageRoute, onOpenChange }: BrowserDataImportDialogProps,
  { api, policy }: BrowserImportSources
) {
  const mounted = useMountedRef()
  const t = useTranslate()
  const grants = useRef(new Set<string>())
  const [files, setFiles] = useState<BrowserImportRun['files']>({})
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [canOfferPasswords, setCanOfferPasswords] = useState(true)
  const kinds: BrowserImportFileKind[] = []
  if (api && policy.passwords && canOfferPasswords && !files.passwords) {
    kinds.push('passwords')
  }
  if (policy.cookies && !files.cookies) {
    kinds.push('cookies')
  }

  useEffect(() => {
    if (!api || !policy.passwords) {
      return
    }
    let current = true
    void api
      .canOfferPasswordFile(profileId)
      .then((available) => {
        if (current) {
          setCanOfferPasswords(available)
        }
      })
      .catch(() => {
        if (current) {
          setCanOfferPasswords(false)
        }
      })
    return () => {
      current = false
    }
  }, [api, policy.passwords, profileId])

  useEffect(() => {
    const owned = grants.current
    return () => {
      for (const id of owned) {
        void api?.release(id).catch(() => {})
      }
      owned.clear()
    }
  }, [api])

  function reset() {
    for (const id of grants.current) {
      void api?.release(id).catch(() => {})
    }
    grants.current.clear()
    setFiles({})
    setError(null)
  }

  async function choose(
    allowed: BrowserImportFileKind[],
    onSelected?: (file: BrowserImportFile) => void
  ) {
    if (busy || !allowed.length) {
      return
    }
    setBusy(true)
    setError(null)
    const failed = t(
      'browser.import.files.failed',
      'Couldn’t import this file. Check the format and try again.'
    )
    async function selectFile() {
      if (!api) {
        const result = await appStoreActions.importCookiesToProfile(profileId, pageRoute)
        if (!mounted.current) {
          return
        }
        if (result.ok) {
          emitBrowserCookieImportToast(
            result.summary,
            t('browser.import.fileImported', 'Imported {{count}} cookies from file.', {
              count: result.summary.importedCookies,
              defaultValue_one: 'Imported {{count}} cookie from file.'
            }),
            result
          )
          onOpenChange(false)
        } else if (result.reason !== 'canceled') {
          setError(browserCookieImportFailureText(result))
        }
        return
      }
      const result = await api.chooseFile(profileId, allowed)
      if (!mounted.current) {
        if (result.status === 'selected') {
          void api.release(result.file.id).catch(() => {})
        }
        return
      }
      if (result.passwordsUnavailable) {
        setCanOfferPasswords(false)
      }
      if (result.status === 'selected') {
        const { file } = result
        grants.current.add(file.id)
        setFiles((prev) => ({ ...prev, [file.kind]: file }))
        onSelected?.(file)
      } else if (result.status !== 'canceled') {
        setError(
          result.status === 'invalid' && result.name
            ? t('browser.import.files.invalid', 'No passwords or cookies in {{file}}.', {
                file: result.name
              })
            : result.status === 'too-large'
              ? t('browser.import.files.large', 'This export is too large. Choose a smaller file.')
              : result.status === 'unavailable'
                ? t(
                    'browser.import.files.unavailable',
                    'Import isn’t available for this file on this computer.'
                  )
                : failed
        )
      }
    }
    try {
      await selectFile()
    } catch {
      if (mounted.current) {
        setError(failed)
      }
    }
    if (mounted.current) {
      setBusy(false)
    }
  }
  return { files, kinds, choose, busy, error, reset }
}

export type ImportFiles = ReturnType<typeof useBrowserImportFiles>

export function ExportedFileRow({
  files,
  disabled,
  initial,
  onChoose
}: {
  files: ImportFiles
  disabled: boolean
  initial: boolean
  onChoose: () => void
}) {
  const t = useTranslate()
  const detail =
    files.kinds.length === 2
      ? t('browser.import.files.detail', 'Passwords as CSV or cookies as JSON')
      : files.kinds[0] === 'passwords'
        ? t('browser.import.files.passwords', 'Passwords as CSV')
        : t('browser.import.files.cookies', 'Cookies as JSON')
  return (
    <SourceRow
      icon={<FileText />}
      name={t('browser.import.files.label', 'Exported file')}
      detail={files.error ?? detail}
      error={Boolean(files.error)}
      disabled={disabled || !files.kinds.length}
      initial={initial}
      onChoose={onChoose}
    />
  )
}

export function ExportNote({ file, done }: { file: BrowserImportFile; done: boolean }) {
  const t = useTranslate()
  const info = { file: file.name }
  return (
    <ImportNote icon={LockKeyhole}>
      {file.kind === 'passwords'
        ? done
          ? t(
              'browser.import.files.deleteCsv',
              'Delete {{file}} now. Anyone who opens it can read your passwords.',
              info
            )
          : t(
              'browser.import.files.warnCsv',
              'Anyone who opens {{file}} can read your passwords. Delete it after importing.',
              info
            )
        : done
          ? t(
              'browser.import.files.deleteJson',
              'Delete {{file}} now. Anyone who opens it can read your sign-ins.',
              info
            )
          : t(
              'browser.import.files.warnJson',
              'Anyone who opens {{file}} can read your sign-ins. Delete it after importing.',
              info
            )}
    </ImportNote>
  )
}
