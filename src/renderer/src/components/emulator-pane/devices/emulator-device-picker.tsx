import { installWindowVisibilityTimeoutPoller } from '@/lib/window-activity/window-visibility-timeout-poller'
import { useEffect, useEffectEvent, useState } from 'react'
import { Check, ChevronDown, ChevronRight } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList
} from '@/components/ui/command'
import { useTranslate } from '@/i18n/use-translate'
import type { SimulatorDeviceRow } from '../session/emulator-pane-types'
import { emulatorDeviceDescription, groupEmulatorDevices } from './emulator-device-picker-groups'

type Props = {
  devices: SimulatorDeviceRow[]
  selectedUdid: string | null
  disabled?: boolean
  /** The paired server that runs these devices; null for this computer. */
  serverLabel?: string | null
  onOpenPicker?: () => Promise<void> | void
  /** Opens, with every group of usable devices expanded, once the devices are listed. */
  openOnMount?: boolean
  /** False while the pane is hidden behind another tab, which a popover would cover. */
  isActive?: boolean
  onSelectDevice: (id: string) => void
}

export function EmulatorDevicePicker({
  devices,
  selectedUdid,
  disabled,
  serverLabel,
  onOpenPicker,
  openOnMount = false,
  isActive = true,
  onSelectDevice
}: Props) {
  const t = useTranslate()
  const [wantsOpen, setOpen] = useState(openOnMount)
  const open = wantsOpen && isActive && devices.length > 0
  const waitingForDevices = wantsOpen && devices.length === 0
  useEffect(() => {
    if (!waitingForDevices) {
      return
    }
    // Opening takes focus, so someone who has moved on to another pane keeps it.
    const onInput = (event: Event): void => {
      if (!(event.target instanceof Element && event.target.closest('[data-emulator-pane]'))) {
        setOpen(false)
      }
    }
    window.addEventListener('pointerdown', onInput, true)
    window.addEventListener('keydown', onInput, true)
    return () => {
      window.removeEventListener('pointerdown', onInput, true)
      window.removeEventListener('keydown', onInput, true)
    }
  }, [waitingForDevices])
  const [search, setSearch] = useState('')
  const [otherOpen, setOtherOpen] = useState(openOnMount)
  const [unavailableOpen, setUnavailableOpen] = useState(true)
  const [sharedOpen, setSharedOpen] = useState(openOnMount)
  const refresh = useEffectEvent(async () => {
    await onOpenPicker?.()
  })
  useEffect(() => {
    if (!open) {
      return undefined
    }
    return installWindowVisibilityTimeoutPoller({ run: () => refresh(), getDelayMs: () => 5000 })
  }, [open])
  const shared = devices.filter((device) => device.runtime === 'shared' || device.environmentId)
  const groups = groupEmulatorDevices(
    devices.filter((device) => device.runtime !== 'shared' && !device.environmentId),
    selectedUdid
  )
  const localHost = serverLabel || t('emulator.share.thisHost', 'this computer')
  const selected = devices.find((device) => device.udid === selectedUdid)
  const chooseLabel = t('emulator.picker.choose', 'Choose emulator')
  const duplicateKeys = new Map<string, number>()
  for (const device of devices) {
    const key = `${device.name} ${emulatorDeviceDescription(device)}`
    duplicateKeys.set(key, (duplicateKeys.get(key) ?? 0) + 1)
  }
  const renderDevice = (device: SimulatorDeviceRow) => {
    const host =
      device.runtime === 'shared'
        ? device.ownerHost || t('emulator.share.unknownHost', 'another paired computer')
        : device.viaHost || localHost
    const location =
      device.runtime === 'shared'
        ? t('emulator.share.relayed', 'Hosted on {{host}} · shared through {{hub}}', {
            host,
            hub: device.viaHost || localHost
          })
        : t('emulator.share.hosted', 'Hosted on {{host}}', { host })
    const state = device.androidUnavailableState
    const unavailable =
      state === 'unauthorized'
        ? t(
            'emulator.picker.allowDebugging',
            'Unlock the phone and allow USB debugging on its screen.'
          )
        : state === 'no permissions'
          ? t(
              'emulator.picker.usbPermissions',
              'The device host needs USB permissions to access this device.'
            )
          : state === 'stream-busy'
            ? t(
                'emulator.picker.streamBusy',
                'Another Orca instance on the device host is using this device. Connect through that instance or close its stream.'
              )
            : state
              ? t('emulator.picker.adbState', 'ADB reports this device as {{state}}.', { state })
              : device.availabilityError
    const description = emulatorDeviceDescription(device)
    const duplicate = (duplicateKeys.get(`${device.name} ${description}`) ?? 0) > 1
    const status =
      device.state === 'Booted'
        ? t('emulator.picker.running', 'Running')
        : device.state === 'Booting'
          ? t('emulator.picker.starting', 'Starting')
          : t('emulator.picker.stopped', 'Stopped')
    return (
      <CommandItem
        key={device.udid}
        value={device.udid}
        keywords={[device.name, location, description, device.udid, unavailable ?? '']}
        disabled={disabled || device.isAvailable === false}
        selection="palette"
        data-current={device.udid === selectedUdid || undefined}
        onSelect={() => {
          onSelectDevice(device.udid)
          setSearch('')
          setOpen(false)
        }}
      >
        <div className="min-w-0 flex-1">
          <div className="truncate">{device.name}</div>
          <div className="text-xs text-muted-foreground">
            {[
              description,
              device.isAvailable === false ? '' : status,
              duplicate ? device.udid.slice(0, 8) : ''
            ]
              .filter(Boolean)
              .join(' · ')}
          </div>
          <div className="text-xs text-muted-foreground">{location}</div>
          {device.isAvailable === false && (
            <div className="text-xs text-muted-foreground">
              {unavailable || t('emulator.picker.runtimeUnavailable', 'Runtime unavailable')}
            </div>
          )}
        </div>
        {device.udid === selectedUdid && <Check className="size-4 shrink-0" />}
      </CommandItem>
    )
  }
  return (
    <Popover
      open={open}
      onOpenChange={(value) => {
        setOpen(value)
        if (!value) {
          setSearch('')
          setSharedOpen(false)
        }
      }}
    >
      <PopoverTrigger asChild>
        <Button
          variant="outline"
          size="xs"
          role="combobox"
          aria-expanded={open}
          aria-label={chooseLabel}
          disabled={disabled}
          className="h-7 w-56 min-w-7 shrink justify-between"
        >
          <span className="truncate">
            {selected ? `${selected.name} · ${emulatorDeviceDescription(selected)}` : chooseLabel}
          </span>
          <ChevronDown className="size-3.5 shrink-0" />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-80 max-w-[calc(100vw-2rem)]" wheelScroll>
        <Command density="menu">
          <CommandInput
            value={search}
            onValueChange={setSearch}
            placeholder={t('emulator.picker.search', 'Search devices…')}
          />
          <CommandList className="max-h-80">
            <CommandEmpty>{t('emulator.picker.empty', 'No matching devices')}</CommandEmpty>
            {groups.used.length > 0 && (
              <CommandGroup heading={t('emulator.picker.used', 'Used devices')}>
                {groups.used.map(renderDevice)}
              </CommandGroup>
            )}
            {groups.other.length > 0 && (
              <CommandGroup>
                {!search && (
                  <CommandItem
                    value="other-devices"
                    onSelect={() => setOtherOpen(!otherOpen)}
                    aria-expanded={otherOpen}
                    selection="palette"
                  >
                    {serverLabel
                      ? t('emulator.picker.otherOnServer', 'Other devices on {{host}}', {
                          host: serverLabel
                        })
                      : t('emulator.picker.other', 'Other devices on this computer')}{' '}
                    ({groups.other.length})
                    <ChevronRight className={otherOpen ? 'ml-auto rotate-90' : 'ml-auto'} />
                  </CommandItem>
                )}
                {(search || otherOpen) && groups.other.map(renderDevice)}
              </CommandGroup>
            )}
            {shared.length > 0 && (
              <CommandGroup>
                {!search && (
                  <CommandItem
                    value="shared-devices"
                    aria-expanded={sharedOpen}
                    selection="palette"
                    onSelect={() => setSharedOpen(!sharedOpen)}
                  >
                    {t('emulator.share.group', 'Shared devices')} ({shared.length})
                    <ChevronRight className={sharedOpen ? 'ml-auto rotate-90' : 'ml-auto'} />
                  </CommandItem>
                )}
                {(sharedOpen || search) && shared.map(renderDevice)}
              </CommandGroup>
            )}
            {groups.unavailable.length > 0 && (
              <CommandGroup>
                {!search && (
                  <CommandItem
                    value="unavailable-devices"
                    onSelect={() => setUnavailableOpen(!unavailableOpen)}
                    aria-expanded={unavailableOpen}
                    selection="palette"
                  >
                    {groups.unavailable.some((device) => device.backend === 'android')
                      ? t('emulator.picker.unavailableDevices', 'Unavailable devices')
                      : t('emulator.picker.unavailable', 'Unavailable runtimes')}{' '}
                    ({groups.unavailable.length})
                    <ChevronRight className={unavailableOpen ? 'ml-auto rotate-90' : 'ml-auto'} />
                  </CommandItem>
                )}
                {(search || unavailableOpen) && groups.unavailable.map(renderDevice)}
              </CommandGroup>
            )}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  )
}
