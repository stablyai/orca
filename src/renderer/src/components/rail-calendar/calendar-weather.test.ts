import { describe, expect, it } from 'vitest'
import {
  PRESET_WEATHER_CITIES,
  WEATHER_CACHE_TTL_MS,
  clearWeatherCity,
  fetchCityWeatherForecast,
  findPresetCity,
  geocodeWeatherCity,
  getWmoWeatherDescription,
  isWeatherCacheFresh,
  loadWeatherCache,
  loadWeatherCity,
  mapWmoCodeToWeatherIcon,
  parseOpenMeteoForecast,
  saveWeatherCache,
  saveWeatherCity
} from './calendar-weather'

function createMemoryStorage(): Storage {
  const map = new Map<string, string>()
  return {
    get length() {
      return map.size
    },
    clear: () => map.clear(),
    getItem: (key) => map.get(key) ?? null,
    key: (index) => Array.from(map.keys())[index] ?? null,
    removeItem: (key) => {
      map.delete(key)
    },
    setItem: (key, value) => {
      map.set(key, value)
    }
  }
}

describe('calendar weather parsing, caching, and offline fallback', () => {
  it('maps WMO codes to monochrome icon kinds and localized labels', () => {
    expect(mapWmoCodeToWeatherIcon(0)).toBe('sun')
    expect(mapWmoCodeToWeatherIcon(2)).toBe('partly-cloudy')
    expect(mapWmoCodeToWeatherIcon(61)).toBe('rain')
    expect(mapWmoCodeToWeatherIcon(73)).toBe('snow')
    expect(mapWmoCodeToWeatherIcon(95)).toBe('storm')
    expect(getWmoWeatherDescription(0, 'zh')).toBe('晴')
    expect(getWmoWeatherDescription(61, 'en')).toBe('Light rain')
  })

  it('starts unset with no hardcoded city, persists selection, clears cleanly, and caches forecasts with TTL', () => {
    const storage = createMemoryStorage()
    expect(loadWeatherCity(storage)).toBeNull()

    const sanFrancisco = findPresetCity('San Francisco')!
    saveWeatherCity(sanFrancisco, storage)
    expect(loadWeatherCity(storage)?.id).toBe('sanfrancisco')

    const now = 1_700_000_000_000
    const parsed = parseOpenMeteoForecast(
      sanFrancisco,
      {
        current: { temperature_2m: 16.6, relative_humidity_2m: 62.4, weather_code: 2 },
        daily: {
          time: ['2026-12-25', '2026-12-26'],
          weather_code: [2, 0],
          temperature_2m_max: [18.2, 19.4],
          temperature_2m_min: [11.8, 10.7],
          relative_humidity_2m_mean: [64.1, 55.2]
        }
      },
      now
    )
    expect(parsed).not.toBeNull()
    expect(parsed?.currentTemp).toBe(17)
    expect(parsed?.days).toHaveLength(2)
    expect(parsed?.days[0]).toMatchObject({
      dateKey: '2026-12-25',
      icon: 'partly-cloudy',
      tempMin: 12,
      tempMax: 18,
      humidity: 64
    })

    saveWeatherCache(parsed!, storage)
    const cached = loadWeatherCache('sanfrancisco', storage)
    expect(cached?.days[1]?.icon).toBe('sun')
    expect(isWeatherCacheFresh(cached, now + WEATHER_CACHE_TTL_MS - 1_000)).toBe(true)
    expect(isWeatherCacheFresh(cached, now + WEATHER_CACHE_TTL_MS + 1_000)).toBe(false)

    clearWeatherCity(storage)
    expect(loadWeatherCity(storage)).toBeNull()
  })

  it('degrades silently to null when network or HTTP request fails', async () => {
    const sampleCity = PRESET_WEATHER_CITIES[0]!
    const failingFetch: typeof fetch = async () => {
      throw new Error('offline')
    }
    expect(await fetchCityWeatherForecast(sampleCity, failingFetch)).toBeNull()

    const errorStatusFetch: typeof fetch = async () => new Response(null, { status: 503 })
    expect(await fetchCityWeatherForecast(sampleCity, errorStatusFetch)).toBeNull()
    expect(await geocodeWeatherCity('UnknownCityXYZ', 'en', failingFetch)).toBeNull()

    // Preset cities still resolve offline with zero network calls.
    const presetOffline = await geocodeWeatherCity('Tokyo', 'en', failingFetch)
    expect(presetOffline?.id).toBe('tokyo')
  })
})
