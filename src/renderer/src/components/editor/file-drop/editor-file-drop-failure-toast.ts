import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { basename } from '@/lib/path'

export function showDroppedFileOpenFailed(filePath: string, source: 'os' | 'workspace'): void {
  const fileName = basename(filePath)
  toast.error(
    source === 'os'
      ? translate(
          'auto.hooks.useGlobalFileDrop.osDropOpenFailed',
          'Could not open {{fileName}}. Check that the file still exists and that its host is connected, then drop it again.',
          { fileName }
        )
      : translate(
          'auto.hooks.useGlobalFileDrop.workspaceOpenFailed',
          'Could not open {{fileName}}. Open it from its source workspace and try again.',
          { fileName }
        )
  )
}
