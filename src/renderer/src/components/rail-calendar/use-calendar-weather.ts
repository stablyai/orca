import { useCallback, useEffect, useMemo, useState } from 'react'
import {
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

export function useCalendarWeather(): CalendarWeatherState {
  const [city, setCity] = useState<WeatherCity | null>(() => loadWeatherCity())
  const [bundle, setBundle] = useState<WeatherForecastBundle | null>(() =>
    city ? loadWeatherCache(city.id) : null
  )
  const [loading, setLoading] = useState(false)
  const [searching, setSearching] = useState(false)
  const [searchNotFound, setSearchNotFound] = useState(false)

  useEffect(() => {
    if (!city) {
      setBundle(null)
      setLoading(false)
      return undefined
    }
    let cancelled = false
    const cached = loadWeatherCache(city.id)
    setBundle(cached)
    if (isWeatherCacheFresh(cached)) {
      setLoading(false)
      return () => {
        cancelled = true
      }
    }
    setLoading(true)
    void fetchCityWeatherForecast(city)
      .then((fresh) => {
        if (cancelled) {
          return
        }
        if (fresh) {
          saveWeatherCache(fresh)
          setBundle(fresh)
        }
      })
      .finally(() => {
        if (!cancelled) {
          setLoading(false)
        }
      })
    return () => {
      cancelled = true
    }
  }, [city])

  const selectCity = useCallback((nextCity: WeatherCity) => {
    setSearchNotFound(false)
    saveWeatherCity(nextCity)
    setCity(nextCity)
  }, [])

  const clearCity = useCallback(() => {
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
    setSearching(true)
    setSearchNotFound(false)
    const resolved = await geocodeWeatherCity(trimmed, locale).catch(() => null)
    setSearching(false)
    if (!resolved) {
      setSearchNotFound(true)
      return false
    }
    saveWeatherCity(resolved)
    setCity(resolved)
    return true
  }, [])

  const dailyByDate = useMemo(() => {
    const map = new Map<string, WeatherDayForecast>()
    if (!bundle) {
      return map
    }
    for (const day of bundle.days) {
      map.set(day.dateKey, day)
    }
    return map
  }, [bundle])

  return {
    city,
    bundle,
    dailyByDate,
    loading,
    searching,
    searchNotFound,
    selectCity,
    clearCity,
    searchCity
  }
}
