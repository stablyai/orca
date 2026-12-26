import React from 'react'
import { User } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { WeatherIcon } from './CalendarWeatherChip'
import {
  getCityDisplayName,
  getWmoWeatherDescription,
  type WeatherCity,
  type WeatherDayForecast
} from './calendar-weather'
import type { SelectedCalendarDetail } from './use-rail-calendar-state'

function buildKeyedPoints(points: readonly string[]): { key: string; text: string }[] {
  const counts = new Map<string, number>()
  return points.map((text) => {
    const occurrence = (counts.get(text) ?? 0) + 1
    counts.set(text, occurrence)
    return { key: `${text}#${occurrence}`, text }
  })
}

export function CalendarDetailMetaRows({
  locale,
  expanded,
  dateLine,
  weatherCity,
  dayWeather,
  detail,
  summaryText,
  assignerLabel,
  handlerLabel
}: {
  locale: 'zh' | 'en'
  expanded: boolean
  dateLine: string
  weatherCity: WeatherCity | null
  dayWeather: WeatherDayForecast | undefined
  detail: SelectedCalendarDetail
  summaryText: string
  assignerLabel: string
  handlerLabel: string
}): React.JSX.Element {
  const t = useTranslate()
  const cityName = weatherCity ? getCityDisplayName(weatherCity, locale) : ''
  const weatherDesc = dayWeather ? getWmoWeatherDescription(dayWeather.weatherCode, locale) : ''
  const tempRange = dayWeather
    ? t('railCalendar.weather.range', '{{min}}–{{max}}°C', {
        min: dayWeather.tempMin,
        max: dayWeather.tempMax
      })
    : ''
  const humidityText =
    dayWeather && dayWeather.humidity !== null
      ? t('railCalendar.weather.humidity', 'Humidity {{value}}%', { value: dayWeather.humidity })
      : null

  return (
    <div
      className={cn(
        'grid gap-x-2.5',
        locale === 'zh' ? 'grid-cols-[62px_minmax(0,1fr)]' : 'grid-cols-[84px_minmax(0,1fr)]',
        expanded ? 'gap-y-3' : 'gap-y-2'
      )}
    >
      <div className="font-medium text-cal-text-sub select-none">
        {t('railCalendar.detail.dateLabel', 'Date:')}
      </div>
      <div className="min-w-0 text-cal-text">{dateLine}</div>

      {weatherCity ? (
        <>
          <div className="font-medium text-cal-text-sub select-none">
            {t('railCalendar.detail.weatherLabel', 'Weather:')}
          </div>
          <div className="min-w-0 text-cal-text">
            {dayWeather ? (
              <span className="inline-flex flex-wrap items-center gap-1.5">
                <WeatherIcon kind={dayWeather.icon} className="size-3.5 text-cal-text-sub" />
                <span>
                  {`${cityName} · ${weatherDesc} ${tempRange}${humidityText ? ` (${humidityText})` : ''}`}
                </span>
              </span>
            ) : (
              <span className="text-cal-text-sub">
                {t('railCalendar.weather.noForecast', 'No forecast for this date')}
              </span>
            )}
          </div>
        </>
      ) : null}

      <div className="font-medium text-cal-text-sub select-none">
        {t('railCalendar.detail.itemLabel', 'Item:')}
      </div>
      <div className="min-w-0 text-cal-text">
        {detail ? (
          <>
            <div className="font-semibold text-cal-text">
              {detail.kind === 'todo' ? detail.todo.title : detail.entry.title}
            </div>
            {summaryText ? (
              <p
                className={cn(
                  'mt-1',
                  expanded
                    ? 'leading-relaxed text-cal-text'
                    : 'line-clamp-2 text-2xs leading-snug text-cal-text-sub'
                )}
              >
                {summaryText}
              </p>
            ) : null}
          </>
        ) : (
          <span className="text-cal-text-sub">
            {t('railCalendar.detail.emptyDay', 'No items scheduled for this day')}
          </span>
        )}
      </div>

      <div className="font-medium text-cal-text-sub select-none">
        {t('railCalendar.detail.assignerLabel', 'Assigned by:')}
      </div>
      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5">
          {detail ? (
            <span className="inline-flex items-center gap-1 rounded-full border border-cal-chip-border bg-cal-chip-bg px-2 py-0.5 text-2xs font-medium text-cal-text">
              <User className="size-3 text-cal-text-sub" />
              <span>{assignerLabel}</span>
            </span>
          ) : (
            <span className="text-cal-text-sub">—</span>
          )}

          <span className="inline-flex items-center gap-1.5">
            <span className="font-medium text-cal-text-sub select-none">
              {t('railCalendar.detail.handlerLabel', 'Assignee:')}
            </span>
            {detail ? (
              <span className="inline-flex items-center gap-1 rounded-full border border-cal-chip-border bg-cal-chip-bg px-2 py-0.5 text-2xs font-medium text-cal-text">
                <User className="size-3 text-cal-text-sub" />
                <span>{handlerLabel}</span>
              </span>
            ) : (
              <span className="text-cal-text-sub">—</span>
            )}
          </span>
        </div>
      </div>
    </div>
  )
}

export function CalendarDetailExpandedBody({
  points,
  reminderSummary,
  attributeSummary
}: {
  points: readonly string[]
  reminderSummary: string
  attributeSummary: string
}): React.JSX.Element {
  const t = useTranslate()
  const keyedPoints = buildKeyedPoints(points)
  return (
    <div
      data-testid="calendar-detail-expanded-body"
      className="flex flex-1 flex-col gap-3 border-t border-cal-border pt-3"
    >
      <div>
        <div className="mb-1.5 text-2xs font-semibold text-cal-text-sub">
          {t('railCalendar.detail.pointsHeading', 'Details & key points')}
        </div>
        <div className="space-y-1.5 rounded-md border border-cal-border bg-cal-surface-soft px-3 py-2.5">
          {keyedPoints.length > 0 ? (
            keyedPoints.map((point) => (
              <div key={point.key} className="flex items-start gap-2 text-xs text-cal-text">
                <span className="text-cal-accent">•</span>
                <span className="leading-relaxed">{point.text}</span>
              </div>
            ))
          ) : (
            <div className="text-xs text-cal-text-sub">
              {t('railCalendar.detail.noPoints', 'No additional details yet.')}
            </div>
          )}
        </div>
      </div>

      <div className="mt-auto flex flex-wrap items-center justify-between gap-2 border-t border-dashed border-cal-border pt-2.5 text-2xs text-cal-text-sub">
        <span>
          {t('railCalendar.detail.reminderMeta', 'Reminder: {{value}}', {
            value: reminderSummary
          })}
        </span>
        <span>
          {t('railCalendar.detail.attrMeta', 'Attribute: {{value}}', {
            value: attributeSummary
          })}
        </span>
      </div>
    </div>
  )
}
