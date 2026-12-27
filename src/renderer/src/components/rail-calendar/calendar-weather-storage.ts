import { isPlainRecord } from '#shared/validation/plain-record'

export type WeatherIconKind = 'sun' | 'partly-cloudy' | 'cloud' | 'rain' | 'snow' | 'fog' | 'storm'

export type WeatherCity = {
  id: string
  name: string
  enName: string
  latitude: number
  longitude: number
}

export type WeatherDayForecast = {
  dateKey: string
  weatherCode: number
  icon: WeatherIconKind
  tempMin: number
  tempMax: number
  humidity: number | null
}

export type WeatherForecastBundle = {
  city: WeatherCity
  fetchedAt: number
  currentTemp: number | null
  currentWeatherCode: number | null
  currentIcon: WeatherIconKind
  currentHumidity: number | null
  days: WeatherDayForecast[]
}

export const CALENDAR_WEATHER_CITY_STORAGE_KEY = 'orca.rail-calendar.weather-city.v1'
export const CALENDAR_WEATHER_CACHE_STORAGE_KEY = 'orca.rail-calendar.weather-cache.v1'
export const WEATHER_CACHE_TTL_MS = 30 * 60_000

const WEATHER_ICON_KINDS: ReadonlySet<string> = new Set([
  'sun',
  'partly-cloudy',
  'cloud',
  'rain',
  'snow',
  'fog',
  'storm'
])

export const PRESET_WEATHER_CITIES: readonly WeatherCity[] = [
  {
    id: 'sanfrancisco',
    name: '旧金山',
    enName: 'San Francisco',
    latitude: 37.7749,
    longitude: -122.4194
  },
  { id: 'newyork', name: '纽约', enName: 'New York', latitude: 40.7128, longitude: -74.006 },
  { id: 'london', name: '伦敦', enName: 'London', latitude: 51.5072, longitude: -0.1276 },
  { id: 'berlin', name: '柏林', enName: 'Berlin', latitude: 52.52, longitude: 13.405 },
  { id: 'tokyo', name: '东京', enName: 'Tokyo', latitude: 35.6762, longitude: 139.6503 },
  { id: 'singapore', name: '新加坡', enName: 'Singapore', latitude: 1.3521, longitude: 103.8198 },
  { id: 'sydney', name: '悉尼', enName: 'Sydney', latitude: -33.8688, longitude: 151.2093 },
  { id: 'shanghai', name: '上海', enName: 'Shanghai', latitude: 31.2304, longitude: 121.4737 },
  { id: 'beijing', name: '北京', enName: 'Beijing', latitude: 39.9042, longitude: 116.4074 },
  { id: 'hongkong', name: '香港', enName: 'Hong Kong', latitude: 22.3193, longitude: 114.1694 }
]

function getDefaultStorage(): Storage | null {
  try {
    return typeof window !== 'undefined' ? window.localStorage : null
  } catch {
    return null
  }
}

function parseWeatherIconKind(value: unknown): WeatherIconKind {
  if (typeof value === 'string' && WEATHER_ICON_KINDS.has(value)) {
    switch (value) {
      case 'sun':
      case 'partly-cloudy':
      case 'cloud':
      case 'rain':
      case 'snow':
      case 'fog':
      case 'storm':
        return value
    }
  }
  return 'cloud'
}

function parseWeatherCity(raw: unknown): WeatherCity | null {
  if (!isPlainRecord(raw)) {
    return null
  }
  if (
    typeof raw.id === 'string' &&
    typeof raw.name === 'string' &&
    typeof raw.latitude === 'number' &&
    typeof raw.longitude === 'number' &&
    Number.isFinite(raw.latitude) &&
    Number.isFinite(raw.longitude)
  ) {
    return {
      id: raw.id,
      name: raw.name,
      enName: typeof raw.enName === 'string' && raw.enName ? raw.enName : raw.name,
      latitude: raw.latitude,
      longitude: raw.longitude
    }
  }
  return null
}

function parseWeatherDayForecast(raw: unknown): WeatherDayForecast | null {
  if (!isPlainRecord(raw)) {
    return null
  }
  if (
    typeof raw.dateKey !== 'string' ||
    typeof raw.weatherCode !== 'number' ||
    !Number.isFinite(raw.weatherCode) ||
    typeof raw.tempMin !== 'number' ||
    !Number.isFinite(raw.tempMin) ||
    typeof raw.tempMax !== 'number' ||
    !Number.isFinite(raw.tempMax)
  ) {
    return null
  }
  return {
    dateKey: raw.dateKey,
    weatherCode: raw.weatherCode,
    icon: parseWeatherIconKind(raw.icon),
    tempMin: raw.tempMin,
    tempMax: raw.tempMax,
    humidity:
      typeof raw.humidity === 'number' && Number.isFinite(raw.humidity) ? raw.humidity : null
  }
}

function parseWeatherForecastBundle(raw: unknown): WeatherForecastBundle | null {
  if (!isPlainRecord(raw) || !Array.isArray(raw.days) || typeof raw.fetchedAt !== 'number') {
    return null
  }
  const city = parseWeatherCity(raw.city)
  if (!city) {
    return null
  }
  const days = raw.days
    .map(parseWeatherDayForecast)
    .filter((day): day is WeatherDayForecast => day !== null)
  return {
    city,
    fetchedAt: raw.fetchedAt,
    currentTemp:
      typeof raw.currentTemp === 'number' && Number.isFinite(raw.currentTemp)
        ? raw.currentTemp
        : null,
    currentWeatherCode:
      typeof raw.currentWeatherCode === 'number' && Number.isFinite(raw.currentWeatherCode)
        ? raw.currentWeatherCode
        : null,
    currentIcon: parseWeatherIconKind(raw.currentIcon),
    currentHumidity:
      typeof raw.currentHumidity === 'number' && Number.isFinite(raw.currentHumidity)
        ? raw.currentHumidity
        : null,
    days
  }
}

export function getCityDisplayName(city: WeatherCity, locale: 'zh' | 'en'): string {
  return locale === 'zh' ? city.name : city.enName || city.name
}

export function findPresetCity(query: string): WeatherCity | null {
  const normalized = query.trim().toLowerCase()
  if (!normalized) {
    return null
  }
  return (
    PRESET_WEATHER_CITIES.find(
      (city) =>
        city.name.toLowerCase() === normalized ||
        city.enName.toLowerCase() === normalized ||
        city.id === normalized
    ) ?? null
  )
}

export function loadWeatherCity(storage: Storage | null = getDefaultStorage()): WeatherCity | null {
  if (!storage) {
    return null
  }
  try {
    const raw = storage.getItem(CALENDAR_WEATHER_CITY_STORAGE_KEY)
    if (!raw) {
      return null
    }
    return parseWeatherCity(JSON.parse(raw))
  } catch {
    return null
  }
}

export function saveWeatherCity(
  city: WeatherCity,
  storage: Storage | null = getDefaultStorage()
): void {
  if (!storage) {
    return
  }
  try {
    storage.setItem(CALENDAR_WEATHER_CITY_STORAGE_KEY, JSON.stringify(city))
  } catch {
    // Ignore storage errors.
  }
}

export function clearWeatherCity(storage: Storage | null = getDefaultStorage()): void {
  if (!storage) {
    return
  }
  try {
    storage.removeItem(CALENDAR_WEATHER_CITY_STORAGE_KEY)
  } catch {
    // Ignore storage errors.
  }
}

export function loadWeatherCache(
  cityId: string,
  storage: Storage | null = getDefaultStorage()
): WeatherForecastBundle | null {
  if (!storage) {
    return null
  }
  try {
    const raw = storage.getItem(CALENDAR_WEATHER_CACHE_STORAGE_KEY)
    if (!raw) {
      return null
    }
    const parsed: unknown = JSON.parse(raw)
    if (!isPlainRecord(parsed)) {
      return null
    }
    return parseWeatherForecastBundle(parsed[cityId])
  } catch {
    return null
  }
}

export function saveWeatherCache(
  bundle: WeatherForecastBundle,
  storage: Storage | null = getDefaultStorage()
): void {
  if (!storage) {
    return
  }
  try {
    const raw = storage.getItem(CALENDAR_WEATHER_CACHE_STORAGE_KEY)
    const parsed: unknown = raw ? JSON.parse(raw) : null
    const existing: Record<string, unknown> = isPlainRecord(parsed) ? { ...parsed } : {}
    existing[bundle.city.id] = bundle
    storage.setItem(CALENDAR_WEATHER_CACHE_STORAGE_KEY, JSON.stringify(existing))
  } catch {
    // Ignore storage errors.
  }
}

export function isWeatherCacheFresh(
  bundle: WeatherForecastBundle | null,
  now = Date.now()
): boolean {
  if (!bundle) {
    return false
  }
  return now - bundle.fetchedAt < WEATHER_CACHE_TTL_MS
}
