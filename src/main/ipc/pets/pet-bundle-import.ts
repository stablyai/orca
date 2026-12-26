import { focusedWindow } from '../../window/app-window-registry'
import { resolveSenderWindow } from '../../window/app-window-routing'
import { translateMain } from '../../i18n/main-i18n'
import {
  PET_BUNDLE_DEFAULT_LABEL,
  PetImportError
} from '../../../shared/pets/pet-import-failure-copy'
import { parseJsonWithoutByteOrderMark } from '../../../shared/text/byte-order-mark'
import { dialog } from 'electron'
import { mkdir, readFile, rename, rm, stat } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { basename, dirname, join } from 'node:path'
import type { CustomPet } from '../../../shared/pets/pet-types'
import { applyCodexPetDefaults, type ResolvedPetManifest } from './pet-bundle'
import { PetManifestSchema, type PetManifest } from './pet-bundle-manifest-schema'
import { buildBundleSprite } from './pet-bundle-sprite-metadata'
import { resolveBundleSpritesheetSource } from './pet-bundle-spritesheet-source'
import { capPetLabel, MAX_MANIFEST_BYTES } from './pet-import-size-limits'
import { getPetsDir } from './pet-storage-paths'
import { copyFileNoFollow, isSymlink } from './pet-symlink-safe-copy'

export async function importPetBundle(
  event: Electron.IpcMainInvokeEvent
): Promise<CustomPet | null> {
  const senderWindow = resolveSenderWindow(event.sender) ?? focusedWindow()?.window ?? null
  // Finder may select pet.json inside the bundle; accept it and use its parent.
  const options: Electron.OpenDialogOptions = {
    title: translateMain('native.dialog.importPetBundle', 'Pick a .codex-pet bundle'),
    properties: ['openFile', 'openDirectory', 'treatPackageAsDirectory']
  }
  const result = senderWindow
    ? await dialog.showOpenDialog(senderWindow, options)
    : await dialog.showOpenDialog(options)
  if (result.canceled || result.filePaths.length === 0) {
    return null
  }
  const picked = result.filePaths[0]
  let bundleDir: string
  try {
    const pickedStat = await stat(picked)
    bundleDir = pickedStat.isDirectory() ? picked : dirname(picked)
  } catch {
    throw new PetImportError('pathUnreadable')
  }

  const manifestPath = join(bundleDir, 'pet.json')
  let manifestStat: Awaited<ReturnType<typeof stat>>
  try {
    manifestStat = await stat(manifestPath)
  } catch {
    throw new PetImportError('manifestMissing')
  }
  if (!manifestStat.isFile() || manifestStat.size > MAX_MANIFEST_BYTES) {
    throw new PetImportError('manifestInvalid')
  }
  if (await isSymlink(manifestPath)) {
    throw new PetImportError('manifestSymlink')
  }

  let manifest: ResolvedPetManifest<PetManifest>
  try {
    const raw = await readFile(manifestPath, 'utf8')
    // Recheck the read size because the file may have grown after stat.
    if (Buffer.byteLength(raw, 'utf8') > MAX_MANIFEST_BYTES) {
      throw new Error('pet.json exceeded the manifest size limit.')
    }
    manifest = applyCodexPetDefaults(PetManifestSchema.parse(parseJsonWithoutByteOrderMark(raw)))
  } catch (error) {
    throw new PetImportError(
      'manifestParseFailed',
      {},
      error instanceof Error ? error.message : 'parse error'
    )
  }

  const { sheetSrc, sheetClass } = await resolveBundleSpritesheetSource(manifest, bundleDir)

  const sprite = await buildBundleSprite(manifest, sheetSrc)

  // Ignore manifest IDs to prevent collisions, unsafe paths and re-import overwrites.
  const id = randomUUID()
  const root = getPetsDir()
  await mkdir(root, { recursive: true })
  const destDir = join(root, id)
  const sheetExt = sheetClass.ext
  const sheetFileName = `spritesheet${sheetExt}`
  // Stage beside the destination so failed copies cannot publish a partial bundle.
  const tmpDir = `${destDir}.tmp`
  try {
    await rm(tmpDir, { recursive: true, force: true }).catch(() => {})
    await mkdir(tmpDir, { recursive: true })
    await copyFileNoFollow(sheetSrc, join(tmpDir, sheetFileName))
    await copyFileNoFollow(manifestPath, join(tmpDir, 'pet.json'))
    await rename(tmpDir, destDir)
  } catch {
    await rm(tmpDir, { recursive: true, force: true }).catch(() => {})
    throw new PetImportError('bundleSaveFailed')
  }

  const label = capPetLabel(
    manifest.displayName ?? manifest.id ?? basename(bundleDir),
    PET_BUNDLE_DEFAULT_LABEL
  )
  return {
    id,
    label,
    fileName: sheetFileName,
    mimeType: sheetClass.mimeType,
    kind: 'bundle',
    sprite,
    ...(manifest.fps !== undefined ? { spriteFps: manifest.fps } : {})
  }
}
