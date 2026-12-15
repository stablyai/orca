import { useLayoutEffect, useState } from 'react'
import { RotateCw } from 'lucide-react'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import {
  hostWindowMaterial,
  usesInterfaceGlass,
  interfaceGlassOpacity,
  resolveWindowMaterial,
  selectableWindowMaterials,
  windowMaterialPreference,
  type WindowMaterial,
  type WindowMaterialHost
} from '../../../../../shared/app-lifecycle/windows/window-material'
import { Slider } from '../../ui/slider'
import { Button } from '../../ui/button'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../../ui/select'
import { SettingsRow } from '../form-controls/SettingsFormControls'
import { useMountedRef } from '@/hooks/useMountedRef'
import { readPrefersReducedTransparency } from '@/hooks/theme/use-reduce-visual-effects'
import {
  activeWindowMaterial,
  rendererWindowMaterialHost
} from '@/app-shell/appearance/window-material-runtime'
import { translate } from '@/i18n/i18n'
import { useTranslate, type Translate } from '@/i18n/use-translate'

type WindowMaterialSettingProps = {
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => void
}

function windowMaterialLabel(
  material: WindowMaterial,
  host: WindowMaterialHost,
  t: Translate = translate
): string {
  if (material === 'off') {
    return t('settings.windowMaterial.off', 'Opaque')
  }
  if (material === 'translucent') {
    return t('settings.windowMaterial.translucent', 'Translucent')
  }
  return host.platform === 'win32'
    ? t('settings.windowMaterial.acrylic', 'Acrylic blur')
    : t('settings.windowMaterial.blur', 'Blurred')
}

function windowMaterialHint(
  settings: GlobalSettings,
  host: WindowMaterialHost,
  t: Translate = translate
): string {
  const description = t(
    'settings.windowMaterial.description',
    'What shows behind translucent terminals. Requires restart.'
  )
  if (selectableWindowMaterials(host).length === 1) {
    return t(
      'settings.windowMaterial.windowsUnsupported',
      'Requires Windows 11 version 22H2 or later.'
    )
  }
  if (windowMaterialPreference(settings, host.platform) === 'off') {
    return description
  }
  if (settings.reduceVisualEffects === true || readPrefersReducedTransparency()) {
    return t(
      'settings.windowMaterial.reducedEffects',
      'Off while Reduce Visual Effects or the system Reduce Transparency setting is on.'
    )
  }
  if (usesInterfaceGlass(settings, host.platform)) {
    return t(
      'settings.windowMaterial.glassHint',
      'Blur the desktop behind sidebars, tabs and chats. Terminal opacity stays separate.'
    )
  }
  if ((settings.terminalBackgroundOpacity ?? 1) >= 1) {
    return t(
      'settings.windowMaterial.needsOpacity',
      'Lower Background Opacity below 1 to see the desktop through terminals.'
    )
  }
  return host.platform === 'linux'
    ? t(
        'settings.windowMaterial.linuxCompositor',
        'Your compositor decides whether to blur it. Requires restart.'
      )
    : description
}

function RestartBanner(): React.JSX.Element {
  const t = useTranslate()
  const [relaunching, setRelaunching] = useState(false)
  const mountedRef = useMountedRef()

  const relaunch = async (): Promise<void> => {
    if (relaunching) {
      return
    }
    setRelaunching(true)
    try {
      await window.api.app.relaunch()
    } catch {
      if (mountedRef.current) {
        setRelaunching(false)
      }
    }
  }

  return (
    <div className="flex items-center justify-between gap-3 rounded-md border border-yellow-500/50 bg-yellow-500/10 px-3 py-2.5">
      <div className="min-w-0 flex-1 space-y-0.5">
        <p className="text-sm font-medium text-yellow-700 dark:text-yellow-300">
          {t('auto.components.settings.TerminalWindowSection.c65bb9ce63', 'Restart required')}
        </p>
        <p className="text-xs text-muted-foreground">
          {t(
            'settings.windowMaterial.restartDescription',
            'Restart Orca to apply the window material change.'
          )}
        </p>
      </div>
      <Button
        size="sm"
        variant="default"
        className="shrink-0 gap-1.5"
        disabled={relaunching}
        onClick={() => void relaunch()}
      >
        <RotateCw className={`size-3 ${relaunching ? 'animate-spin' : ''}`} />
        {relaunching
          ? t('auto.components.settings.TerminalWindowSection.907131d741', 'Restarting…')
          : t('auto.components.settings.TerminalWindowSection.8abdab9f7c', 'Restart now')}
      </Button>
    </div>
  )
}

function GlassOpacitySetting({
  settings,
  updateSettings
}: WindowMaterialSettingProps): React.JSX.Element {
  const t = useTranslate()
  const label = t('settings.windowMaterial.glassOpacity', 'Glass opacity')
  const [draft, setDraft] = useState<number | null>(null)
  const opacity = draft ?? interfaceGlassOpacity(settings.interfaceGlassOpacity)
  // Preview without persisting every pointer movement.
  useLayoutEffect(() => {
    if (draft === null) {
      return
    }
    const style = document.documentElement.style
    style.setProperty('--interface-glass-preview', `${draft}%`)
    return () => {
      style.removeProperty('--interface-glass-preview')
    }
  }, [draft])
  return (
    <SettingsRow
      label={label}
      description={t(
        'settings.windowMaterial.glassOpacityHint',
        'Lower values show more of the desktop.'
      )}
      control={
        <div className="flex w-44 items-center gap-2">
          <Slider
            min={10}
            max={95}
            step={1}
            value={[opacity]}
            thumbLabels={[label]}
            thumbValueLabels={[`${opacity}%`]}
            onPointerCancel={() => setDraft(null)}
            onValueChange={([value]) => setDraft(value)}
            onValueCommit={([value]) => {
              setDraft(null)
              updateSettings({ interfaceGlassOpacity: value })
            }}
          />
          <span className="w-10 shrink-0 text-right text-sm tabular-nums">{opacity}%</span>
        </div>
      }
    />
  )
}

/** Desktop main window only; the web client cannot create or restart the host's window. */
export function WindowMaterialSetting({
  settings,
  updateSettings
}: WindowMaterialSettingProps): React.JSX.Element {
  const t = useTranslate()
  const host = rendererWindowMaterialHost()
  const selectable = selectableWindowMaterials(host)
  const glass = usesInterfaceGlass(settings, host.platform)
  const label = t('settings.windowMaterial.fc2ba9b528', 'Window material')
  // Why compare resolved values: opacity and Reduce Visual Effects also decide the material.
  const restartPending =
    resolveWindowMaterial(settings, host, readPrefersReducedTransparency()) !==
    activeWindowMaterial()

  return (
    <>
      <SettingsRow
        label={label}
        description={windowMaterialHint(settings, host, t)}
        control={
          <Select
            value={
              glass
                ? 'glass'
                : hostWindowMaterial(windowMaterialPreference(settings, host.platform), host)
            }
            disabled={selectable.length === 1}
            onValueChange={(value) => {
              if (host.platform === 'darwin' && value === 'glass') {
                updateSettings({ windowMaterial: 'blur', interfaceGlass: true })
                return
              }
              const material = selectable.find((option) => option === value)
              if (material) {
                updateSettings(
                  glass
                    ? { windowMaterial: material, interfaceGlass: false }
                    : { windowMaterial: material }
                )
              }
            }}
          >
            <SelectTrigger size="sm" className="min-w-[160px]" aria-label={label}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {selectable.map((material) => (
                <SelectItem key={material} value={material}>
                  {windowMaterialLabel(material, host, t)}
                </SelectItem>
              ))}
              {host.platform === 'darwin' ? (
                <SelectItem value="glass">
                  {t('settings.windowMaterial.liquidGlass', 'Liquid glass')}
                </SelectItem>
              ) : null}
            </SelectContent>
          </Select>
        }
      />
      {glass ? <GlassOpacitySetting settings={settings} updateSettings={updateSettings} /> : null}
      {restartPending ? <RestartBanner /> : null}
    </>
  )
}
