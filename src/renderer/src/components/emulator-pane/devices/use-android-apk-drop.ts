import { errorMessage } from '../../../../../shared/errors/error-message'
import { pairedAndroidRoute } from '@/lib/simulator/runtime/paired-android-project'
import { useEffect, useRef } from 'react'
import { toast } from 'sonner'
import { useOsFileDropOwner } from '@/lib/files/drop/use-os-file-drop-owner'
import { useTranslate } from '@/i18n/use-translate'
import { emulatorRuntimeTarget } from '@/lib/simulator/runtime/emulator-runtime-target'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { bytesToBase64 } from '@/runtime/files/reads/runtime-paged-file-read'
import { createNonSecureContextUuid } from '../../../../../shared/identifiers/non-secure-context-uuid'
import {
  APK_CHUNK_BYTES,
  MAX_APK_BYTES,
  type AndroidApkPart
} from '../../../../../shared/emulator/android-apk-transfer'

export function useAndroidApkDrop(worktreeId: string, device: string | undefined) {
  const t = useTranslate()
  const root = useRef<HTMLElement | null>(null)
  const active = useRef<AbortController | null>(null)
  useEffect(
    () => () => {
      active.current?.abort()
      active.current = null
    },
    [worktreeId, device]
  )
  return useOsFileDropOwner(root, {
    kind: 'files',
    canAccept: !!device,
    onFiles: async (files) => {
      if (!device) {
        return
      }
      const [file] = files
      if (
        files.length !== 1 ||
        !file ||
        !/\.apk$/i.test(file.name) ||
        !file.size ||
        file.size > MAX_APK_BYTES
      ) {
        toast.error(t('emulator.apk.invalid', 'Drop one APK file, up to 512 MiB.'))
        return
      }
      if (active.current) {
        toast.error(t('emulator.apk.busy', 'Wait for the current APK install to finish.'))
        return
      }
      const controller = new AbortController()
      active.current = controller
      const route = pairedAndroidRoute(device)
      const target = route?.target ?? emulatorRuntimeTarget(worktreeId)
      const id = createNonSecureContextUuid()
      const send = (part: AndroidApkPart) => {
        // Let the relay acknowledge the in-flight part before sending cancellation.
        if (part.action !== 'cancel') {
          controller.signal.throwIfAborted()
        }
        return callRuntimeRpc(
          target,
          'emulator.androidApkUpload',
          { device: route?.device ?? device, id, part },
          {
            timeoutMs: 100_000
          }
        )
      }
      const status = toast.loading(
        t('emulator.apk.upload', 'Uploading {{file}}…', { file: file.name })
      )
      try {
        await send({ action: 'start', size: file.size })
        for (let offset = 0; offset < file.size; offset += APK_CHUNK_BYTES) {
          controller.signal.throwIfAborted()
          const bytes = await file.slice(offset, offset + APK_CHUNK_BYTES).arrayBuffer()
          await send({ action: 'write', offset, data: bytesToBase64(new Uint8Array(bytes)) })
        }
        toast.loading(t('emulator.apk.install', 'Installing {{file}}…', { file: file.name }), {
          id: status
        })
        await send({ action: 'install' })
        controller.signal.throwIfAborted()
        toast.success(t('emulator.apk.done', 'Installed {{file}}.', { file: file.name }), {
          id: status
        })
      } catch (error) {
        await send({ action: 'cancel' }).catch(() => {})
        if (controller.signal.aborted) {
          toast.dismiss(status)
        } else {
          toast.error(errorMessage(error), { id: status })
        }
      }
      if (active.current === controller) {
        active.current = null
      }
    }
  })
}
