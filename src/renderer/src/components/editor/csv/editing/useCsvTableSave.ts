import { useEffect, useRef, useState } from 'react'
import { CsvPreviewError } from '@/lib/editor/csv/csv-preview-error'
import { runWithFinally } from '@/lib/run-with-finally'

export function useCsvTableSave({
  onSave,
  commitSource,
  fail
}: {
  onSave?: (content: string) => Promise<boolean>
  commitSource: () => string | null
  fail: (reason: unknown) => void
}): { saving: boolean; save: () => Promise<void> } {
  const [saving, setSaving] = useState(false)
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])
  const save = async (): Promise<void> => {
    if (!onSave || saving) {
      return
    }
    const source = commitSource()
    if (source === null) {
      return
    }
    setSaving(true)
    await runWithFinally(
      async () => {
        try {
          if (!(await onSave(source))) {
            fail(new CsvPreviewError('save-failed'))
          }
        } catch (reason) {
          fail(reason)
        }
      },
      () => {
        if (mounted.current) {
          setSaving(false)
        }
      }
    )
  }
  return { saving, save }
}
