import { isPlainRecord } from '#shared/validation/plain-record'
import {
  findPresetCity,
  type WeatherCity,
  type WeatherDayForecast,
  type WeatherForecastBundle,
  type WeatherIconKind
} from './calendar-weather-storage'

export * from './calendar-weather-storage'

const WEATHER_FETCH_TIMEOUT_MS = 5_000

export function mapWmoCodeToWeatherIcon(code: number | null | undefined): WeatherIconKind {
  if (code === null || code === undefined || !Number.isFinite(code)) {
    return 'cloud'
  }
  if (code === 0) {
    return 'sun'
  }
  if (code === 1 || code === 2) {
    return 'partly-cloudy'
  }
  if (code === 3) {
    return 'cloud'
  }
  if (code === 45 || code === 48) {
    return 'fog'
  }
  if ((code >= 71 && code <= 77) || code === 85 || code === 86) {
    return 'snow'
  }
  if (code >= 95) {
    return 'storm'
  }
  if ((code >= 51 && code <= 67) || (code >= 80 && code <= 82)) {
    return 'rain'
  }
  return 'cloud'
}

export function getWmoWeatherDescription(
  code: number | null | undefined,
  locale: 'zh' | 'en'
): string {
  const zh = locale === 'zh'
  if (code === 0) {
    return zh ? '晴' : 'Clear'
  }
  if (code === 1) {
    return zh ? '晴间多云' : 'Mostly clear'
  }
  if (code === 2) {
    return zh ? '多云' : 'Partly cloudy'
  }
  if (code === 3) {
    return zh ? '阴' : 'Overcast'
  }
  if (code === 45 || code === 48) {
    return zh ? '雾' : 'Fog'
  }
  if (code !== null && code !== undefined && code >= 51 && code <= 57) {
    return zh ? '毛毛雨' : 'Drizzle'
  }
  if (code === 61 || code === 80) {
    return zh ? '小雨' : 'Light rain'
  }
  if (code === 63 || code === 81) {
    return zh ? '中雨' : 'Rain'
  }
  if (code === 65 || code === 82 || code === 66 || code === 67) {
    return zh ? '大雨' : 'Heavy rain'
  }
  if (
    code !== null &&
    code !== undefined &&
    ((code >= 71 && code <= 77) || code === 85 || code === 86)
  ) {
    return zh ? '雪' : 'Snow'
  }
  if (code !== null && code !== undefined && code >= 95) {
    return zh ? '雷阵雨' : 'Thunderstorm'
  }
  return zh ? '多云' : 'Cloudy'
}

function readUnknownArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : []
}

function readFiniteNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

export function parseOpenMeteoForecast(
  city: WeatherCity,
  payload: unknown,
  now = Date.now()
): WeatherForecastBundle | null {
  if (!isPlainRecord(payload)) {
    return null
  }
  const daily = isPlainRecord(payload.daily) ? payload.daily : null
  const current = isPlainRecord(payload.current) ? payload.current : null
  if (!daily || !Array.isArray(daily.time)) {
    return null
  }
  const times = readUnknownArray(daily.time)
  const codes = readUnknownArray(daily.weather_code)
  const maxTemps = readUnknownArray(daily.temperature_2m_max)
  const minTemps = readUnknownArray(daily.temperature_2m_min)
  const humidities = readUnknownArray(daily.relative_humidity_2m_mean)

  const days: WeatherDayForecast[] = []
  for (let i = 0; i < times.length; i += 1) {
    const dateKey = times[i]
    const maxVal = readFiniteNumber(maxTemps[i])
    const minVal = readFiniteNumber(minTemps[i])
    if (typeof dateKey !== 'string' || maxVal === null || minVal === null) {
      continue
    }
    const weatherCode = readFiniteNumber(codes[i]) ?? 3
    const humidityVal = readFiniteNumber(humidities[i])
    days.push({
      dateKey,
      weatherCode,
      icon: mapWmoCodeToWeatherIcon(weatherCode),
      tempMin: Math.round(minVal),
      tempMax: Math.round(maxVal),
      humidity: humidityVal !== null ? Math.round(humidityVal) : null
    })
  }

  const currentTempRaw = readFiniteNumber(current?.temperature_2m)
  const currentTemp =
    currentTempRaw !== null ? Math.round(currentTempRaw) : (days[0]?.tempMax ?? null)
  const currentWeatherCode = readFiniteNumber(current?.weather_code) ?? days[0]?.weatherCode ?? null
  const currentHumidityRaw = readFiniteNumber(current?.relative_humidity_2m)
  const currentHumidity =
    currentHumidityRaw !== null ? Math.round(currentHumidityRaw) : (days[0]?.humidity ?? null)

  return {
    city,
    fetchedAt: now,
    currentTemp,
    currentWeatherCode,
    currentIcon: mapWmoCodeToWeatherIcon(currentWeatherCode),
    currentHumidity,
    days
  }
}

export async function fetchCityWeatherForecast(
  city: WeatherCity,
  fetchImpl: typeof fetch = fetch
): Promise<WeatherForecastBundle | null> {
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), WEATHER_FETCH_TIMEOUT_MS)
  try {
    const url =
      `https://api.open-meteo.com/v1/forecast?latitude=${encodeURIComponent(String(city.latitude))}` +
      `&longitude=${encodeURIComponent(String(city.longitude))}` +
      '&current=temperature_2m,relative_humidity_2m,weather_code' +
      '&daily=weather_code,temperature_2m_max,temperature_2m_min,relative_humidity_2m_mean' +
      '&timezone=auto&forecast_days=14'
    const response = await fetchImpl(url, { signal: controller.signal })
    if (!response.ok) {
      return null
    }
    const payload: unknown = await response.json()
    return parseOpenMeteoForecast(city, payload)
  } catch {
    return null
  } finally {
    clearTimeout(timeout)
  }
}

export async function geocodeWeatherCity(
  query: string,
  locale: 'zh' | 'en',
  fetchImpl: typeof fetch = fetch
): Promise<WeatherCity | null> {
  const trimmed = query.trim()
  if (!trimmed) {
    return null
  }
  const preset = findPresetCity(trimmed)
  if (preset) {
    return preset
  }
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), WEATHER_FETCH_TIMEOUT_MS)
  try {
    const url =
      `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(trimmed)}` +
      `&count=1&language=${locale}&format=json`
    const response = await fetchImpl(url, { signal: controller.signal })
    if (!response.ok) {
      return null
    }
    const payload: unknown = await response.json()
    if (!isPlainRecord(payload) || !Array.isArray(payload.results)) {
      return null
    }
    const first = payload.results[0]
    if (!isPlainRecord(first)) {
      return null
    }
    const name = typeof first.name === 'string' ? first.name : null
    const latitude = readFiniteNumber(first.latitude)
    const longitude = readFiniteNumber(first.longitude)
    if (!name || latitude === null || longitude === null) {
      return null
    }
    const idSuffix =
      typeof first.id === 'number' && Number.isFinite(first.id)
        ? String(first.id)
        : `${latitude.toFixed(2)}_${longitude.toFixed(2)}`
    return {
      id: `custom-${idSuffix}`,
      name,
      enName: name,
      latitude,
      longitude
    }
  } catch {
    return null
  } finally {
    clearTimeout(timeout)
  }
}
