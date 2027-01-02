import { app, Menu, type WebContents } from 'electron'
import { z } from 'zod'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import {
  PET_AGENT_BASE_ANIMATIONS,
  type PetWindowAction,
  type PetWindowPresentation
} from '../../../shared/pets/pet-window-types'
import { isLinuxWaylandSession } from '../../../shared/app-lifecycle/launch/linux-wayland-session'
import { PET_SIZE_MAX, PET_SIZE_MIN, type CustomPet } from '../../../shared/pets/pet-types'
import type { NativeSettingsProjection } from '../../core-desktop/native-settings-projection'
import { translateMain } from '../../i18n/main-i18n'
import { safelyFocusApp, safelyRevealWindow } from '../../window/activation/focus-existing-window'
import { mainWindowWebContents, windowOfSender } from '../../window/app-window-registry'
import { sendToSenderWindow } from '../../window/app-window-routing'
import { PetWindow } from '../../window/pet/pet-window'
import { quitAttemptCoordinator } from '../../window/quit-attempt-coordinator'
import type { IpcHandleRegistrar } from '../lazy-ipc-handle-group'
import { isFullTrustUIRenderer } from '../ui'
import { readPetFile } from './pet-file-read'

const Presentation = lazyZodSchema(() =>
  z.object({
    petId: z.string().max(256),
    // The page validates sprite fields as it does for the in-window pet; main needs only a file name.
    customPet: z
      .custom<CustomPet>(
        (value) =>
          z.object({ id: z.string(), fileName: z.string(), mimeType: z.string() }).safeParse(value)
            .success
      )
      .nullable(),
    size: z.number().min(PET_SIZE_MIN).max(PET_SIZE_MAX),
    baseAnimation: z.enum(PET_AGENT_BASE_ANIMATIONS)
  })
)
const Extent = lazyZodSchema(() =>
  z.object({
    width: z.number().int().min(1).max(PET_SIZE_MAX),
    height: z.number().int().min(1).max(PET_SIZE_MAX)
  })
)
const Point = lazyZodSchema(() => z.object({ x: z.number().int(), y: z.number().int() }))

/**
 * Wayland lets no app place its own window or keep it on top. Forcing X11 there does not help:
 * XWayland drops the press that starts a drag. So the session decides, not Electron's platform.
 */
function isPetWindowSupported(): boolean {
  return !isLinuxWaylandSession({ platform: process.platform, env: process.env })
}

export function registerPetWindowHandlers(
  nativeSettings: NativeSettingsProjection,
  ipc: IpcHandleRegistrar
): void {
  // Every full Orca window publishes; the pet lives as long as any of them does.
  const published = new Map<WebContents, PetWindowPresentation>()
  const watched = new WeakSet<WebContents>()
  // By id, so a read that arrives after a pet switch still gets the pet it asked for.
  const shownCustomPets = new Map<string, CustomPet>()

  const publisher = (): WebContents | null => {
    const main = mainWindowWebContents()
    return main && published.has(main) ? main : ([...published.keys()].at(-1) ?? null)
  }
  /** Every action takes the pet off the desktop now, not once each Orca window has caught up. */
  const dismiss = (action: PetWindowAction): void => {
    const target = publisher()
    published.clear()
    petWindow.close()
    if (target) {
      sendToSenderWindow(target, 'petWindow:action', action)
    }
  }
  const petWindow = new PetWindow({
    readAnchor: () => {
      // Saved state may be hand-edited or from another build; a bad anchor falls back to the default corner.
      const anchor = Point.safeParse(nativeSettings.getUI().petWindowAnchor)
      return anchor.success ? anchor.data : null
    },
    saveAnchor: (petWindowAnchor) =>
      void nativeSettings.requestCoreWrite({ kind: 'ui', updates: { petWindowAnchor } }),
    onUnusable: () => dismiss('move-inside')
  })
  const reconcile = (): void => {
    const source = publisher()
    const presentation = source && published.get(source)
    if (presentation) {
      petWindow.show(presentation)
    } else {
      petWindow.close()
    }
  }
  const forget = (contents: WebContents): void => {
    if (published.delete(contents)) {
      reconcile()
    }
  }
  // Quitting closes the pet before Orca's own windows can cancel the quit.
  quitAttemptCoordinator.registerParticipant({ onQuitAttemptAborted: reconcile })

  ipc.handle('petWindow:isSupported', () => isPetWindowSupported())
  ipc.handle('petWindow:present', (event, value: unknown): void => {
    const { sender } = event
    if (!isFullTrustUIRenderer(sender) || !isPetWindowSupported()) {
      return
    }
    if (value === null) {
      forget(sender)
      return
    }
    const presentation = Presentation.parse(value)
    published.set(sender, presentation)
    if (presentation.customPet) {
      shownCustomPets.set(presentation.customPet.id, presentation.customPet)
    }
    if (!watched.has(sender)) {
      watched.add(sender)
      sender.once('destroyed', () => forget(sender))
      sender.on('render-process-gone', () => forget(sender))
    }
    reconcile()
  })

  ipc.handle('petWindow:getPresentation', (event) =>
    petWindow.owns(event.sender) ? petWindow.current : null
  )
  ipc.handle('petWindow:readPet', (event, id: unknown) => {
    const pet =
      petWindow.owns(event.sender) && typeof id === 'string' ? shownCustomPets.get(id) : null
    return pet ? readPetFile(pet.id, pet.fileName, pet.kind) : null
  })
  ipc.handle('petWindow:fit', (event, size: unknown): void => {
    if (petWindow.owns(event.sender)) {
      petWindow.fitToSprite(Extent.parse(size))
    }
  })
  ipc.handle('petWindow:drag', (event, grabbed: unknown): void => {
    if (petWindow.owns(event.sender)) {
      petWindow.drag(Point.parse(grabbed))
    }
  })
  const revealOrca = (): void => {
    const target = publisher()
    const orca = target && windowOfSender(target)?.window
    if (!orca) {
      return
    }
    safelyFocusApp(app)
    safelyRevealWindow(orca)
  }

  ipc.handle('petWindow:endDrag', (event): void => {
    if (petWindow.owns(event.sender)) {
      petWindow.endDrag()
    }
  })
  ipc.handle('petWindow:openOrca', (event): void => {
    if (petWindow.owns(event.sender)) {
      revealOrca()
    }
  })
  ipc.handle('petWindow:openMenu', (event): void => {
    const window = petWindow.baseWindow
    if (!window || !petWindow.owns(event.sender)) {
      return
    }
    Menu.buildFromTemplate([
      {
        label: translateMain('native.pet.openOrca', 'Open Orca'),
        click: revealOrca
      },
      { type: 'separator' },
      {
        label: translateMain('native.pet.moveInside', 'Move back into Orca'),
        click: () => dismiss('move-inside')
      },
      {
        label: translateMain('native.pet.hide', 'Hide pet'),
        click: () => dismiss('hide')
      }
    ]).popup({ window })
  })
}
