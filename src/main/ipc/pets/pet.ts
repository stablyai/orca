import { focusedWindow } from '../../window/app-window-registry'
import { resolveSenderWindow } from '../../window/app-window-routing'
import { translateMain } from '../../i18n/main-i18n'
import {
  CUSTOM_PET_DEFAULT_LABEL,
  PetImportError,
  type PetImportFailure
} from '../../../shared/pets/pet-import-failure-copy'
import { dialog, ipcMain } from 'electron'
import type { IpcHandleRegistrar } from '../lazy-ipc-handle-group'
import { copyFile, mkdir, readFile, rm, stat } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { basename, extname, join, normalize, sep } from 'node:path'
import { z } from 'zod'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import type { CustomPet } from '../../../shared/pets/pet-types'
import { importPetBundle } from './pet-bundle-import'
import { classifyFile } from './pet-image-formats'
import { MAX_BYTES } from './pet-import-size-limits'
import { getPetsDir, isSafeId, resolvePetFile } from './pet-storage-paths'

// Validate untrusted IPC shape before resolvePetFile applies path constraints.
const PetFileRequestSchema = lazyZodSchema(() =>
  z.object({
    id: z.string(),
    fileName: z.string(),
    kind: z.enum(['image', 'bundle']).optional()
  })
)

// Known refusals return as data so the renderer can translate them by code.
async function withPetImportFailure(
  run: () => Promise<CustomPet | null>
): Promise<CustomPet | PetImportFailure | null> {
  try {
    return await run()
  } catch (error) {
    if (error instanceof PetImportError) {
      return error.failure
    }
    throw error
  }
}

export function registerPetHandlers(ipc: IpcHandleRegistrar = ipcMain): void {
  ipc.handle('pet:import', (event) =>
    withPetImportFailure(async (): Promise<CustomPet | null> => {
      const senderWindow = resolveSenderWindow(event.sender) ?? focusedWindow()?.window ?? null
      const options: Electron.OpenDialogOptions = {
        title: translateMain('native.dialog.pickPet', 'Pick pet'),
        properties: ['openFile'],
        // APNG uses .png; its missing macOS UTI can hide other formats when listed separately.
        filters: [
          {
            name: translateMain('native.dialog.petImage', 'Pet image'),
            extensions: ['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg']
          }
        ]
      }
      const result = senderWindow
        ? await dialog.showOpenDialog(senderWindow, options)
        : await dialog.showOpenDialog(options)
      if (result.canceled || result.filePaths.length === 0) {
        return null
      }
      const src = result.filePaths[0]
      const classified = classifyFile(src)
      if (!classified) {
        throw new PetImportError('unsupportedFile')
      }
      let srcStat: Awaited<ReturnType<typeof stat>>
      try {
        srcStat = await stat(src)
      } catch {
        throw new PetImportError('fileUnreadable')
      }
      if (!srcStat.isFile()) {
        throw new PetImportError('notAFile')
      }
      if (srcStat.size > MAX_BYTES) {
        throw new PetImportError('fileTooLarge', {
          size: (srcStat.size / (1024 * 1024)).toFixed(1),
          max: MAX_BYTES / (1024 * 1024)
        })
      }

      const dir = getPetsDir()
      await mkdir(dir, { recursive: true })
      const id = randomUUID()
      // Keep the extension so pet:read can recover MIME type without another lookup.
      const fileName = `${id}${classified.ext}`
      const dest = join(dir, fileName)
      try {
        await copyFile(src, dest)
      } catch {
        await rm(dest, { force: true }).catch(() => {})
        throw new PetImportError('saveFailed')
      }

      const rawLabel = basename(src, extname(src)).trim()
      const label = rawLabel.length > 0 ? rawLabel.slice(0, 40) : CUSTOM_PET_DEFAULT_LABEL
      return {
        id,
        label,
        fileName,
        mimeType: classified.mimeType,
        kind: 'image'
      }
    })
  )

  ipc.handle('pet:importPetBundle', (event) => withPetImportFailure(() => importPetBundle(event)))

  ipc.handle(
    'pet:read',
    async (
      _event,
      id: string,
      fileName: string,
      kind?: 'image' | 'bundle'
    ): Promise<ArrayBuffer | null> => {
      let parsed: z.infer<typeof PetFileRequestSchema>
      try {
        parsed = PetFileRequestSchema.parse({ id, fileName, kind })
      } catch {
        throw new Error('Invalid pet:read arguments')
      }
      // Pre-bundle persisted pets omit kind.
      const filePath = resolvePetFile(parsed.id, parsed.fileName, parsed.kind ?? 'image')
      if (!filePath) {
        return null
      }
      try {
        const buf = await readFile(filePath)
        return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength)
      } catch (error) {
        console.warn('[pet-overlay] pet:read failed', error)
        return null
      }
    }
  )

  ipc.handle(
    'pet:delete',
    async (_event, id: string, fileName: string, kind?: 'image' | 'bundle'): Promise<void> => {
      let parsed: z.infer<typeof PetFileRequestSchema>
      try {
        parsed = PetFileRequestSchema.parse({ id, fileName, kind })
      } catch {
        throw new Error('Invalid pet:delete arguments')
      }
      if (!isSafeId(parsed.id)) {
        return
      }
      if ((parsed.kind ?? 'image') === 'bundle') {
        // Recheck containment before recursive removal.
        const root = normalize(getPetsDir())
        const target = normalize(join(root, parsed.id))
        if (!target.startsWith(root + sep)) {
          return
        }
        try {
          await rm(target, { recursive: true, force: true })
        } catch (error) {
          console.warn('[pet-overlay] pet:delete (bundle) failed', error)
        }
        return
      }
      const filePath = resolvePetFile(parsed.id, parsed.fileName, 'image')
      if (!filePath) {
        return
      }
      try {
        await rm(filePath, { force: true })
      } catch (error) {
        console.warn('[pet-overlay] pet:delete failed', error)
      }
    }
  )
}
