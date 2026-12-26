import { useContext, useEffect, useRef, useState } from 'react'
import { Download } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { DelayedLoadingStatus } from '@/components/ui/DelayedLoadingStatus'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { AttachmentOverSizeLimitError } from '#shared/agent-session/agent-session-attachment-paged-read'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import { isChatAttachmentStorePath } from '#shared/native-chat/attachments/native-chat-text-attachment-references'
import { NativeChatMarkdownImageOwnerContext } from '@/components/native-chat/media/images/native-chat-markdown-image-owner'
import { formatAttachmentPreviewError } from '@/components/native-chat/media/text/native-chat-text-attachment-error'
import { createChatAttachmentReader } from '@/components/native-chat/media/text/native-chat-text-attachment-read'
import { saveNativeChatAttachment } from '@/components/native-chat/media/files/native-chat-attachment-save'
import { chatAttachmentZip } from '@/components/native-chat/media/files/native-chat-attachment-zip'

// Even at 50 MiB each, keep the archive and its directory below the ZIP32 offset limit.
const MAX_ZIP_FILES = 80
const ZIP_NAME = 'attachments.zip'

export function NativeChatAttachmentZip({
  paths,
  target,
  stagedPaths
}: {
  paths: readonly string[]
  target?: RuntimeClientTarget | null
  stagedPaths?: ReadonlySet<string>
}) {
  const owner = useContext(NativeChatMarkdownImageOwnerContext)
  const host = target ?? owner?.runtimeContext?.target
  if (!host || owner?.isVisible === false || paths.length < 2) {
    return null
  }
  const files = [...new Set(paths)].filter(
    (path) => isChatAttachmentStorePath(path) && !stagedPaths?.has(path)
  )
  return files.length >= 2 ? (
    <SaveZip key={JSON.stringify([host, owner?.sessionId, files])} paths={files} target={host} />
  ) : null
}

async function saveFiles(
  paths: readonly string[],
  target: RuntimeClientTarget,
  signal: AbortSignal,
  onProgress: (value: number) => void,
  t: Translate
): Promise<string> {
  let file = ZIP_NAME
  try {
    const read = createChatAttachmentReader(target)
    const chunks = chatAttachmentZip(paths, read, signal, (current) => {
      file = current?.name ?? ZIP_NAME
      onProgress(current?.position ?? 0)
    })
    await saveNativeChatAttachment(ZIP_NAME, chunks, () => {
      signal.throwIfAborted()
      read.assertCurrent?.()
    })
  } catch (error) {
    if (!signal.aborted) {
      return error instanceof AttachmentOverSizeLimitError
        ? t(
            'components.native-chat.attachment.browserLimit',
            'These files are too large for one browser download. Save them separately or use the desktop app.'
          )
        : t(
            'components.native-chat.attachment.zipFailed',
            'Couldn’t save the ZIP ({{file}}). {{reason}}',
            {
              file,
              reason: error instanceof Error ? formatAttachmentPreviewError(error.message, t) : ''
            }
          )
    }
  }
  return ''
}

function SaveZip({ paths, target }: { paths: string[]; target: RuntimeClientTarget }) {
  const t = useTranslate()
  const active = useRef<AbortController | null>(null)
  const [saving, setSaving] = useState<number | null>(null)
  const [failure, setFailure] = useState('')
  useEffect(() => () => active.current?.abort(), [])

  const save = async () => {
    if (active.current) {
      return
    }
    if (paths.length > MAX_ZIP_FILES) {
      setFailure(
        t('components.native-chat.attachment.zipLimit', 'Save up to {{limit}} files in one ZIP.', {
          limit: MAX_ZIP_FILES
        })
      )
      return
    }
    const controller = new AbortController()
    active.current = controller
    const { signal } = controller
    setSaving(0)
    setFailure('')
    // Even if formatting the error fails, release the save guard and allow a retry.
    const message = await saveFiles(paths, target, signal, setSaving, t).catch(
      () => 'Couldn’t save the ZIP.'
    )
    active.current = null
    setSaving(null)
    setFailure(message)
  }

  return (
    <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
      <Button
        type="button"
        variant="link-muted"
        size="inlineText"
        className="min-h-5"
        disabled={saving !== null}
        onClick={() => void save()}
      >
        <Download aria-hidden />
        {t('components.native-chat.attachment.saveZip', 'Save {{count}} files as ZIP', {
          count: paths.length
        })}
      </Button>
      {saving ? (
        <>
          <DelayedLoadingStatus
            label={t(
              'components.native-chat.attachment.zipProgress',
              'Saving {{current}} of {{total}}',
              { current: saving, total: paths.length }
            )}
          />
          <Button
            type="button"
            variant="ghost"
            size="xs-compact"
            onClick={() => active.current?.abort()}
          >
            {t('common.cancel', 'Cancel')}
          </Button>
        </>
      ) : null}
      {failure ? (
        <span role="alert" className="text-xs text-destructive wrap-anywhere">
          {failure}
        </span>
      ) : null}
    </div>
  )
}
