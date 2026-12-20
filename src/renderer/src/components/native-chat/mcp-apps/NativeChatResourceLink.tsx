import { useEffect, useRef, useState } from 'react'
import { Download, Loader2 } from 'lucide-react'
import { toast } from 'sonner'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import type { McpResourceLink } from '../../../../../shared/native-chat/mcp-apps/native-chat-mcp-app'
import { readMcpResourceLink, type McpAppRow } from './mcp-app-requests'

export function NativeChatResourceLink({ row, link }: { row: McpAppRow; link: McpResourceLink }) {
  const t = useTranslate()
  const [busy, setBusy] = useState(false)
  const current = useRef(false)
  useEffect(() => {
    current.current = true
    return () => {
      current.current = false
    }
  }, [])
  if (isWebClientLocation() || !window.api?.fs?.saveDownloadedFile) {
    return null
  }
  const download = () => {
    setBusy(true)
    void readMcpResourceLink(row, link.id)
      .then(async (file) => {
        if (current.current) {
          await window.api.fs.saveDownloadedFile({ ...file, suggestedName: link.name })
        }
      })
      .catch(() => {
        if (current.current) {
          toast.error(
            t(
              'components.native-chat.mcpResourceLink.failed',
              'This file could not be downloaded. Ask the tool for a new link and try again.'
            )
          )
        }
      })
      .finally(() => {
        if (current.current) {
          setBusy(false)
        }
      })
  }
  return (
    <Button
      variant="ghost-inset"
      size="sm"
      className="max-w-full justify-start"
      aria-label={t('components.native-chat.mcpResourceLink.download', 'Download {{name}}', {
        name: link.name
      })}
      disabled={busy}
      onClick={download}
    >
      {busy ? (
        <Loader2 aria-hidden className="size-4 animate-spin" />
      ) : (
        <Download aria-hidden className="size-4" />
      )}
      <span className="truncate">{link.name}</span>
    </Button>
  )
}
