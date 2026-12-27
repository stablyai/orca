import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  WEATHER_CACHE_TTL_MS,
  clearWeatherCity,
  fetchCityWeatherForecast,
  geocodeWeatherCity,
  isWeatherCacheFresh,
  loadWeatherCache,
  loadWeatherCity,
  saveWeatherCache,
  saveWeatherCity,
  type WeatherCity,
  type WeatherDayForecast,
  type WeatherForecastBundle
} from './calendar-weather'

export type CalendarWeatherState = {
  city: WeatherCity | null
  bundle: WeatherForecastBundle | null
  dailyByDate: Map<string, WeatherDayForecast>
  loading: boolean
  searching: boolean
  searchNotFound: boolean
  selectCity: (city: WeatherCity) => void
  clearCity: () => void
  searchCity: (query: string, locale: 'zh' | 'en') => Promise<boolean>
}

function startWeatherForecastSync(
  city: WeatherCity,
  callbacks: {
    onCached: (cached: WeatherForecastBundle | null) => void
    onLoading: (loading: boolean) => void
    onFresh: (fresh: WeatherForecastBundle) => void
    onStale: () => void
  }
): () => void {
  let cancelled = false
  let revalidateTimer: ReturnType<typeof setTimeout> | null = null

  const scheduleRevalidation = (fetchedAt: number): void => {
    if (revalidateTimer !== null) {
      clearTimeout(revalidateTimer)
    }
    const delayMs = Math.max(1_000, fetchedAt + WEATHER_CACHE_TTL_MS - Date.now())
    revalidateTimer = setTimeout(() => {
      if (!cancelled) {
        callbacks.onStale()
      }
    }, delayMs)
  }

  const onVisibility = (): void => {
    if (
      !cancelled &&
      typeof document !== 'undefined' &&
      document.visibilityState === 'visible' &&
      !isWeatherCacheFresh(loadWeatherCache(city.id))
    ) {
      callbacks.onStale()
    }
  }
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', onVisibility)
  }

  const cached = loadWeatherCache(city.id)
  callbacks.onCached(cached)
  if (isWeatherCacheFresh(cached) && cached) {
    callbacks.onLoading(false)
    scheduleRevalidation(cached.fetchedAt)
  } else {
    callbacks.onLoading(true)
    void fetchCityWeatherForecast(city)
      .then((fresh) => {
        if (cancelled || !fresh) {
          return
        }
        saveWeatherCache(fresh)
        callbacks.onFresh(fresh)
        scheduleRevalidation(fresh.fetchedAt)
      })
      .finally(() => {
        if (!cancelled) {
          callbacks.onLoading(false)
        }
      })
  }

  return () => {
    cancelled = true
    if (revalidateTimer !== null) {
      clearTimeout(revalidateTimer)
    }
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', onVisibility)
    }
  }
}

export function useCalendarWeather(): CalendarWeatherState {
  const [city, setCity] = useState<WeatherCity | null>(() => loadWeatherCity())
  const [bundle, setBundle] = useState<WeatherForecastBundle | null>(() =>
    city ? loadWeatherCache(city.id) : null
  )
  const [loading, setLoading] = useState(false)
  const [searching, setSearching] = useState(false)
  const [searchNotFound, setSearchNotFound] = useState(false)
  const [refreshNonce, setRefreshNonce] = useState(0)
  const searchGenRef = useRef(0)
  const mountedRef = useRef(true)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      searchGenRef.current += 1
    }
  }, [])

  useEffect(() => {
    if (!city) {
      setBundle(null)
      setLoading(false)
      return undefined
    }
    return startWeatherForecastSync(city, {
      onCached: setBundle,
      onLoading: setLoading,
      onFresh: setBundle,
      onStale: () => setRefreshNonce((count) => count + 1)
    })
  }, [city, refreshNonce])

  const selectCity = useCallback((nextCity: WeatherCity) => {
    searchGenRef.current += 1
    setSearching(false)
    setSearchNotFound(false)
    saveWeatherCity(nextCity)
    setCity(nextCity)
    setRefreshNonce((count) => count + 1)
  }, [])

  const clearCity = useCallback(() => {
    searchGenRef.current += 1
    setSearching(false)
    setSearchNotFound(false)
    clearWeatherCity()
    setCity(null)
    setBundle(null)
  }, [])

  const searchCity = useCallback(async (query: string, locale: 'zh' | 'en'): Promise<boolean> => {
    const trimmed = query.trim()
    if (!trimmed) {
      return false
    }
    const gen = ++searchGenRef.current
    setSearching(true)
    setSearchNotFound(false)
    const resolved = await geocodeWeatherCity(trimmed, locale).catch(() => null)
    if (!mountedRef.current || gen !== searchGenRef.current) {
      return false
    }
    setSearching(false)
    if (!resolved) {
      setSearchNotFound(true)
      return false
    }
    saveWeatherCity(resolved)
    setCity(resolved)
    setRefreshNonce((count) => count + 1)
    return true
  }, [])

  const activeBundle = city && bundle && bundle.city.id === city.id ? bundle : null

  const dailyByDate = useMemo(() => {
    const map = new Map<string, WeatherDayForecast>()
    if (!activeBundle) {
      return map
    }
    for (const day of activeBundle.days) {
      map.set(day.dateKey, day)
    }
    return map
  }, [activeBundle])

  return {
    city,
    bundle: activeBundle,
    dailyByDate,
    loading,
    searching,
    searchNotFound,
    selectCity,
    clearCity,
    searchCity
  }
}
