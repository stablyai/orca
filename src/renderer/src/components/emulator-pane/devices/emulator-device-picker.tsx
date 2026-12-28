import { useEffect, useState } from 'react'
import { Check, ChevronDown, ChevronRight } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Collapse } from '@/components/ui/collapse'
import { cn } from '@/lib/class-names'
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
import type { SimulatorDeviceRow } from '@/lib/simulator/runtime/emulator-pane-types'
import { emulatorDeviceDescription, groupEmulatorDevices } from './emulator-device-picker-groups'

type Props = {
  devices: SimulatorDeviceRow[]
  selectedUdid: string | null
  disabled?: boolean
  /** The first list is still loading. */
  listing?: boolean
  variant?: 'outline' | 'default'
  className?: string
  /** The paired server that runs these devices; null for this computer. */
  serverLabel?: string | null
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
  listing,
  variant = 'outline',
  className,
  serverLabel,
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
  const [unavailableOpen, setUnavailableOpen] = useState(false)
  const groups = groupEmulatorDevices(devices, selectedUdid)
  const selected = devices.find((device) => device.udid === selectedUdid)
  const chooseLabel = t('emulator.picker.choose', 'Choose emulator')
  const duplicateKeys = new Map<string, number>()
  for (const device of devices) {
    const key = `${device.name} ${emulatorDeviceDescription(device)}`
    duplicateKeys.set(key, (duplicateKeys.get(key) ?? 0) + 1)
  }
  const renderDevice = (device: SimulatorDeviceRow) => {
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
        keywords={[device.name, description, device.udid, device.availabilityError ?? '']}
        disabled={device.isAvailable === false}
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
            {[description, status, duplicate ? device.udid.slice(0, 8) : '']
              .filter(Boolean)
              .join(' · ')}
          </div>
          {device.isAvailable === false && (
            <div className="text-xs text-muted-foreground">
              {device.availabilityError ||
                t('emulator.picker.runtimeUnavailable', 'Runtime unavailable')}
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
        }
      }}
    >
      <PopoverTrigger asChild>
        <Button
          variant={variant}
          size="xs"
          role="combobox"
          aria-expanded={open}
          aria-label={chooseLabel}
          disabled={disabled || devices.length === 0}
          className={cn(
            'h-7 min-w-0 grow shrink basis-[120px] max-w-max justify-between',
            className
          )}
        >
          {listing ? (
            <span
              aria-hidden="true"
              className="block h-2.5 w-[120px] min-w-0 shrink rounded bg-foreground/15"
            />
          ) : (
            <span className="max-w-72 truncate">
              {selected ? `${selected.name} · ${emulatorDeviceDescription(selected)}` : chooseLabel}
            </span>
          )}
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
                    <ChevronRight
                      className={cn(
                        'ml-auto transition-transform motion-reduce:transition-none',
                        otherOpen && 'rotate-90'
                      )}
                    />
                  </CommandItem>
                )}
                <Collapse open={Boolean(search || otherOpen)}>
                  {groups.other.map(renderDevice)}
                </Collapse>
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
                    {t('emulator.picker.unavailable', 'Unavailable runtimes')} (
                    {groups.unavailable.length})
                    <ChevronRight
                      className={cn(
                        'ml-auto transition-transform motion-reduce:transition-none',
                        unavailableOpen && 'rotate-90'
                      )}
                    />
                  </CommandItem>
                )}
                <Collapse open={Boolean(search || unavailableOpen)}>
                  {groups.unavailable.map(renderDevice)}
                </Collapse>
              </CommandGroup>
            )}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  )
}
