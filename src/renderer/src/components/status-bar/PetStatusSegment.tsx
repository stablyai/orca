import React from 'react'
import { Check, PackageOpen, Trash2, Upload } from 'lucide-react'
import { toast } from 'sonner'
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuPortal,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { BUNDLED_PET, BUNDLED_PETS, findBundledPet, isBundledPetId } from '../pet/pet-models'
import { isPetBobMode, PET_SIZE_MAX, PET_SIZE_MIN, type PetBobMode } from '#shared/pets/pet-types'
import { useTranslate } from '@/i18n/use-translate'
import { readIpcErrorDetail } from '@/runtime/errors/ipc-error'
import { useUiLanguageRevision } from '@/i18n/use-ui-language-revision'
import { isPetImportFailure } from '../../../../shared/pets/pet-import-failure-copy'
import { customPetLabel, petImportFailureText } from '../pet/pet-import-failure-text'
import { appStoreActions } from '@/store/actions'
import { isPairedWebClientWindow } from '@/app-shell/chrome/desktop-window-chrome'
import { usePetWindowSupported } from '../pet/window/use-pet-window-supported'

function PetFloatingMotionSubmenu(): React.JSX.Element {
  const t = useTranslate()
  const petBobMode = useAppStoreKey('petBobMode')
  const setPetBobMode = appStoreActions.setPetBobMode
  const bobModeLabels: Record<PetBobMode, string> = {
    auto: t('auto.components.status.bar.PetStatusSegment.floatingMotionAuto', 'Auto'),
    on: t('auto.components.status.bar.PetStatusSegment.floatingMotionOn', 'On'),
    off: t('auto.components.status.bar.PetStatusSegment.floatingMotionOff', 'Off')
  }

  return (
    <DropdownMenuSub>
      <DropdownMenuSubTrigger>
        {t('auto.components.status.bar.PetStatusSegment.floatingMotion', 'Floating motion')}
        <span className="ml-auto pl-4 text-xs text-muted-foreground">
          {bobModeLabels[petBobMode]}
        </span>
      </DropdownMenuSubTrigger>
      <DropdownMenuPortal>
        <DropdownMenuSubContent className="min-w-[140px]">
          <DropdownMenuRadioGroup
            value={petBobMode}
            onValueChange={(value) => {
              if (isPetBobMode(value)) {
                setPetBobMode(value)
              }
            }}
          >
            <DropdownMenuRadioItem value="auto" onSelect={(event) => event.preventDefault()}>
              {bobModeLabels.auto}
            </DropdownMenuRadioItem>
            <DropdownMenuRadioItem value="on" onSelect={(event) => event.preventDefault()}>
              {bobModeLabels.on}
            </DropdownMenuRadioItem>
            <DropdownMenuRadioItem value="off" onSelect={(event) => event.preventDefault()}>
              {bobModeLabels.off}
            </DropdownMenuRadioItem>
          </DropdownMenuRadioGroup>
        </DropdownMenuSubContent>
      </DropdownMenuPortal>
    </DropdownMenuSub>
  )
}

// Keep visibility separate from experimental enablement so users can dismiss the pet without revisiting Settings.
function PetStatusSegmentInner(): React.JSX.Element {
  const t = useTranslate()
  useUiLanguageRevision()
  const petVisible = useAppStoreKey('petVisible')
  const setPetVisible = appStoreActions.setPetVisible
  const petId = useAppStoreKey('petId')
  const setPetId = appStoreActions.setPetId
  const customPets = useAppStoreKey('customPets')
  const addCustomPet = appStoreActions.addCustomPet
  const removeCustomPet = appStoreActions.removeCustomPet
  const petSize = useAppStoreKey('petSize')
  const setPetSize = appStoreActions.setPetSize
  const petOutsideWindow = useAppStoreKey('petOutsideWindow')
  const canShowOutside = usePetWindowSupported()
  const openSettingsPage = appStoreActions.openSettingsPage
  const openSettingsTarget = appStoreActions.openSettingsTarget

  const bundled = isBundledPetId(petId)
  const activeBundled = bundled ? (findBundledPet(petId) ?? BUNDLED_PET) : null
  const activeCustom = bundled ? null : customPets.find((m) => m.id === petId)
  const activeLabel = activeBundled
    ? activeBundled.label
    : activeCustom
      ? customPetLabel(activeCustom, t)
      : t('auto.components.status.bar.PetStatusSegment.petFallbackLabel', 'Pet')
  const label = petVisible
    ? activeLabel
    : t('auto.components.status.bar.PetStatusSegment.petHiddenLabel', '{{pet}} hidden', {
        pet: activeLabel
      })

  const handleImport = async (): Promise<void> => {
    console.log('[pet-overlay] upload: click')
    if (!window.api?.pet?.import) {
      console.warn('[pet-overlay] upload: window.api.pet.import missing — restart Orca')
      toast.error(
        t(
          'auto.components.status.bar.PetStatusSegment.e6234bcc17',
          'Custom pet upload needs a full app restart (not just reload).'
        )
      )
      return
    }
    try {
      const model = await window.api.pet.import()
      console.log('[pet-overlay] upload: result', model)
      if (!model) {
        return
      }
      if (isPetImportFailure(model)) {
        toast.error(petImportFailureText(model))
        return
      }
      addCustomPet(model)
      if (!petVisible) {
        setPetVisible(true)
      }
      setPetId(model.id)
    } catch (error) {
      console.error('[pet-overlay] upload: error', error)
      toast.error(
        readIpcErrorDetail(error) ??
          t('auto.components.status.bar.PetStatusSegment.f395c9a685', 'Failed to import file')
      )
    }
  }

  const handleImportPetBundle = async (): Promise<void> => {
    if (!window.api?.pet?.importPetBundle) {
      toast.error(
        t(
          'auto.components.status.bar.PetStatusSegment.2021d4f6db',
          'Pet bundle import needs a full app restart (not just reload).'
        )
      )
      return
    }
    try {
      const model = await window.api.pet.importPetBundle()
      if (!model) {
        return
      }
      if (isPetImportFailure(model)) {
        toast.error(petImportFailureText(model))
        return
      }
      addCustomPet(model)
      if (!petVisible) {
        setPetVisible(true)
      }
      setPetId(model.id)
    } catch (error) {
      console.error('[pet-overlay] pet bundle: error', error)
      toast.error(
        readIpcErrorDetail(error) ??
          t('auto.components.status.bar.PetStatusSegment.cef0ab4636', 'Failed to import pet bundle')
      )
    }
  }

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          className="group inline-flex items-center cursor-pointer pl-1 py-0.5"
          aria-label={t('auto.components.status.bar.PetStatusSegment.aec479308a', 'Pet menu')}
        >
          <span
            className={`rounded px-1 py-0.5 text-[11px] font-medium text-muted-foreground group-hover:bg-accent/70 group-hover:text-foreground ${petVisible ? '' : 'opacity-50'}`}
          >
            {label}
          </span>
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent side="top" align="end" sideOffset={8} className="min-w-[220px]">
        <DropdownMenuLabel>
          {t('auto.components.status.bar.PetStatusSegment.34c25dfe9c', 'Pet')}
        </DropdownMenuLabel>
        <DropdownMenuItem
          onSelect={(event) => {
            event.preventDefault()
            setPetVisible(!petVisible)
          }}
        >
          {petVisible
            ? t('auto.components.status.bar.PetStatusSegment.1fbc51cc77', 'Hide pet')
            : t('auto.components.status.bar.PetStatusSegment.6d0a8cd179', 'Show pet')}
        </DropdownMenuItem>
        {isPairedWebClientWindow() ? null : (
          <DropdownMenuCheckboxItem
            checked={petOutsideWindow && canShowOutside !== false}
            disabled={canShowOutside !== true}
            onSelect={(event) => event.preventDefault()}
            onCheckedChange={(checked) => {
              appStoreActions.setPetOutsideWindow(checked)
              if (checked && !petVisible) {
                setPetVisible(true)
              }
            }}
          >
            {t(
              'auto.components.status.bar.PetStatusSegment.showOutsideWindow',
              'Show outside Orca window'
            )}
            {canShowOutside === false ? (
              <span className="ml-auto pl-4 text-xs text-muted-foreground">
                {t(
                  'auto.components.status.bar.PetStatusSegment.outsideUnavailable',
                  'Not on Wayland'
                )}
              </span>
            ) : null}
          </DropdownMenuCheckboxItem>
        )}
        {/* Resize in place for oversized imports; stop pointer propagation so Radix keeps the menu open during dragging. */}
        <div
          className="px-2 py-1.5"
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => e.stopPropagation()}
          onKeyDown={(e) => e.stopPropagation()}
        >
          <div className="mb-1 flex items-center justify-between text-[11px] text-muted-foreground">
            <span>{t('auto.components.status.bar.PetStatusSegment.2f7bbaa457', 'Size')}</span>
            <span className="tabular-nums">
              {petSize}
              {t('auto.components.status.bar.PetStatusSegment.c6aa805b1b', 'px')}
            </span>
          </div>
          <input
            type="range"
            min={PET_SIZE_MIN}
            max={PET_SIZE_MAX}
            step={10}
            value={petSize}
            onChange={(e) => setPetSize(Number(e.target.value))}
            className="w-full"
            aria-label={t('auto.components.status.bar.PetStatusSegment.b75484a01a', 'Pet size')}
          />
        </div>
        <PetFloatingMotionSubmenu />
        <DropdownMenuSub>
          <DropdownMenuSubTrigger>
            {t('auto.components.status.bar.PetStatusSegment.0608ad02a2', 'Choose pet')}
          </DropdownMenuSubTrigger>
          {/* Portal the submenu out of the parent content’s scroll clipping. */}
          <DropdownMenuPortal>
            <DropdownMenuSubContent scrollable className="min-w-[220px]">
              {BUNDLED_PETS.map((pet) => {
                const selected = pet.id === petId
                return (
                  <DropdownMenuItem
                    key={pet.id}
                    onSelect={() => {
                      if (!petVisible) {
                        setPetVisible(true)
                      }
                      setPetId(pet.id)
                    }}
                  >
                    <span className="flex w-4 items-center justify-center">
                      {selected ? <Check className="size-3.5" aria-hidden /> : null}
                    </span>
                    {pet.label}
                  </DropdownMenuItem>
                )
              })}
              {customPets.length > 0 ? <DropdownMenuSeparator /> : null}
              {customPets.map((model) => {
                const selected = model.id === petId
                return (
                  <DropdownMenuItem
                    key={model.id}
                    className="group"
                    onSelect={() => {
                      if (!petVisible) {
                        setPetVisible(true)
                      }
                      setPetId(model.id)
                    }}
                  >
                    <span className="flex w-4 items-center justify-center">
                      {selected ? <Check className="size-3.5" aria-hidden /> : null}
                    </span>
                    <span className="flex-1 truncate">{customPetLabel(model, t)}</span>
                    <button
                      type="button"
                      className="ml-2 flex size-5 items-center justify-center rounded text-muted-foreground hover:bg-destructive/15 hover:text-destructive"
                      aria-label={t(
                        'auto.components.status.bar.PetStatusSegment.3668339495',
                        'Remove {{value0}}',
                        { value0: customPetLabel(model, t) }
                      )}
                      onClick={(event) => {
                        event.stopPropagation()
                        event.preventDefault()
                        removeCustomPet(model.id)
                      }}
                    >
                      <Trash2 className="size-3" aria-hidden />
                    </button>
                  </DropdownMenuItem>
                )
              })}
              <DropdownMenuSeparator />
              <DropdownMenuItem
                onSelect={() => {
                  // Close the menu before the native picker so macOS cannot show it behind the dropdown overlay.
                  void handleImport()
                }}
              >
                <Upload className="size-3.5" aria-hidden />
                {t('auto.components.status.bar.PetStatusSegment.59b5955621', 'Upload your own…')}
              </DropdownMenuItem>
              <DropdownMenuItem
                onSelect={() => {
                  void handleImportPetBundle()
                }}
              >
                <PackageOpen className="size-3.5" aria-hidden />
                {t(
                  'auto.components.status.bar.PetStatusSegment.ed176ad68f',
                  'Import .codex-pet bundle…'
                )}
              </DropdownMenuItem>
            </DropdownMenuSubContent>
          </DropdownMenuPortal>
        </DropdownMenuSub>
        <DropdownMenuSeparator />
        <DropdownMenuItem
          onSelect={() => {
            openSettingsTarget({
              pane: 'experimental',
              repoId: null,
              sectionId: 'experimental-pet'
            })
            openSettingsPage()
          }}
        >
          {t('auto.components.status.bar.PetStatusSegment.cd8c6c654c', 'Pet settings…')}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

export const PetStatusSegment = React.memo(PetStatusSegmentInner)
