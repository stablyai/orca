import React, { useState } from 'react'
import {
  Cloud,
  CloudFog,
  CloudLightning,
  CloudRain,
  CloudSnow,
  CloudSun,
  MapPin,
  Search,
  Sun
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import {
  getCityDisplayName,
  getWmoWeatherDescription,
  PRESET_WEATHER_CITIES,
  type WeatherCity,
  type WeatherForecastBundle,
  type WeatherIconKind
} from './calendar-weather'

export function WeatherIcon({
  kind,
  className
}: {
  kind: WeatherIconKind
  className?: string
}): React.JSX.Element {
  const iconClass = cn('shrink-0', className)
  switch (kind) {
    case 'sun':
      return <Sun className={iconClass} aria-hidden />
    case 'partly-cloudy':
      return <CloudSun className={iconClass} aria-hidden />
    case 'rain':
      return <CloudRain className={iconClass} aria-hidden />
    case 'snow':
      return <CloudSnow className={iconClass} aria-hidden />
    case 'fog':
      return <CloudFog className={iconClass} aria-hidden />
    case 'storm':
      return <CloudLightning className={iconClass} aria-hidden />
    case 'cloud':
      return <Cloud className={iconClass} aria-hidden />
  }
}

type CalendarWeatherChipProps = {
  city: WeatherCity | null
  bundle: WeatherForecastBundle | null
  locale: 'zh' | 'en'
  searching: boolean
  searchNotFound: boolean
  onSelectCity: (city: WeatherCity) => void
  onClearCity: () => void
  onSearchCity: (query: string, locale: 'zh' | 'en') => Promise<boolean>
}

export function CalendarWeatherChip({
  city,
  bundle,
  locale,
  searching,
  searchNotFound,
  onSelectCity,
  onClearCity,
  onSearchCity
}: CalendarWeatherChipProps): React.JSX.Element {
  const t = useTranslate()
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')

  const cityName = city ? getCityDisplayName(city, locale) : null
  const currentSummary =
    cityName && bundle && bundle.currentTemp !== null
      ? `${cityName} · ${getWmoWeatherDescription(bundle.currentWeatherCode, locale)} ${bundle.currentTemp}°C`
      : (cityName ?? t('railCalendar.weather.addCity', 'Weather'))

  const handleSubmit = async (event: React.FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault()
    if (!query.trim()) {
      return
    }
    const ok = await onSearchCity(query, locale)
    if (ok) {
      setQuery('')
      setOpen(false)
    }
  }

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          data-testid="calendar-weather-chip"
          title={t('railCalendar.weather.switchCity', 'Switch weather city')}
          className="inline-flex h-7 items-center gap-1.5 rounded-md border border-cal-border bg-cal-surface px-2.5 text-2xs font-medium text-cal-text transition-colors hover:border-cal-selected-ring hover:bg-cal-selected-bg hover:text-cal-accent focus-visible:ring-2 focus-visible:ring-cal-selected-ring focus-visible:outline-none"
        >
          <WeatherIcon
            kind={bundle?.currentIcon ?? (city ? 'cloud' : 'partly-cloudy')}
            className="size-3.5 text-cal-text-sub"
          />
          <span className="max-w-44 truncate tabular-nums">{currentSummary}</span>
        </button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-72">
        <div className="cal-sky-surface space-y-3">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 text-xs font-semibold text-cal-text">
              <MapPin className="size-3.5 text-cal-accent" />
              <span>{t('railCalendar.weather.cityPickerTitle', 'Weather city')}</span>
            </div>
            {city ? (
              <button
                type="button"
                data-testid="calendar-weather-clear-btn"
                onClick={() => {
                  onClearCity()
                  setOpen(false)
                }}
                className="text-2xs text-cal-text-sub transition-colors hover:text-cal-accent"
              >
                {t('railCalendar.weather.clearCity', 'Turn off')}
              </button>
            ) : null}
          </div>

          <form
            onSubmit={(event) => void handleSubmit(event)}
            className="flex items-center gap-1.5"
          >
            <Input
              data-testid="calendar-weather-city-input"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder={t('railCalendar.weather.cityPlaceholder', 'Enter city name...')}
              className="flex-1"
            />
            <Button
              type="submit"
              size="sm"
              variant="secondary"
              aria-label={t('railCalendar.weather.searchCity', 'Search city')}
              disabled={searching || !query.trim()}
            >
              <Search className="size-3.5" aria-hidden />
            </Button>
          </form>

          {searchNotFound ? (
            <p className="text-2xs text-cal-text-sub">
              {t(
                'railCalendar.weather.cityNotFound',
                'City not found or offline. Try a preset city.'
              )}
            </p>
          ) : null}

          <div className="flex flex-wrap gap-1.5">
            {PRESET_WEATHER_CITIES.map((preset) => {
              const active = preset.id === city?.id
              return (
                <button
                  key={preset.id}
                  type="button"
                  onClick={() => {
                    onSelectCity(preset)
                    setOpen(false)
                  }}
                  className={cn(
                    'rounded-md border px-2 py-0.5 text-2xs transition-colors',
                    active
                      ? 'border-cal-accent bg-cal-accent font-medium text-cal-accent-fg'
                      : 'border-cal-border bg-cal-surface-soft text-cal-text hover:border-cal-selected-ring hover:bg-cal-selected-bg hover:text-cal-accent'
                  )}
                >
                  {getCityDisplayName(preset, locale)}
                </button>
              )
            })}
          </div>
        </div>
      </PopoverContent>
    </Popover>
  )
}
