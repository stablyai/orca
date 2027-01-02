import { useCallback, useEffect, useRef, useState } from 'react'
import {
  loadTerminalFontStyle,
  loadTerminalTextScale,
  saveTerminalFontStyle,
  saveTerminalTextScale,
  subscribeTerminalFontSettings
} from '../../storage/preferences'
import { terminalFontDefaults } from './terminal-font-defaults'
import type { TerminalFontStyle } from './terminal-font-style'

export type TerminalFontSettings = {
  textScale: number
  fontStyle: TerminalFontStyle
  /** Shows a size without saving it, e.g. while the slider is dragged. */
  previewTextScale: (scale: number) => void
  selectTextScale: (scale: number) => void
  selectFontStyle: (style: TerminalFontStyle) => void
  isDefault: boolean
  /** Puts the defaults back; returns what puts the person's choices back. */
  reset: () => () => void
}

// A selection made before the initial storage read resolves must win over that older read.
export function useTerminalFontSettings(): TerminalFontSettings {
  const [defaults] = useState(terminalFontDefaults)
  const [textScale, setTextScale] = useState(defaults.textScale)
  const [fontStyle, setFontStyle] = useState(defaults.fontStyle)
  const userSelectedScaleRef = useRef(false)
  const userSelectedStyleRef = useRef(false)
  useEffect(() => {
    let stale = false
    void Promise.all([
      loadTerminalTextScale(defaults.textScale),
      loadTerminalFontStyle(defaults.fontStyle)
    ]).then(([scale, style]) => {
      if (stale) {
        return
      }
      if (!userSelectedScaleRef.current) {
        setTextScale(scale)
      }
      if (!userSelectedStyleRef.current) {
        setFontStyle(style)
      }
    })
    // A save from another screen (Font and size over Terminal) lands here too.
    const unsubscribe = subscribeTerminalFontSettings(defaults, (change) => {
      if ('textScale' in change) {
        setTextScale(change.textScale)
      } else {
        setFontStyle(change.fontStyle)
      }
    })
    return () => {
      stale = true
      unsubscribe()
    }
  }, [defaults])
  const previewTextScale = useCallback((scale: number) => {
    userSelectedScaleRef.current = true
    setTextScale(scale)
  }, [])
  const selectTextScale = useCallback((scale: number) => {
    userSelectedScaleRef.current = true
    setTextScale(scale)
    void saveTerminalTextScale(scale)
  }, [])
  const selectFontStyle = useCallback((style: TerminalFontStyle) => {
    userSelectedStyleRef.current = true
    setFontStyle(style)
    void saveTerminalFontStyle(style)
  }, [])
  const reset = useCallback(() => {
    selectTextScale(defaults.textScale)
    selectFontStyle(defaults.fontStyle)
    return () => {
      selectTextScale(textScale)
      selectFontStyle(fontStyle)
    }
  }, [defaults, fontStyle, selectFontStyle, selectTextScale, textScale])
  const isDefault =
    textScale === defaults.textScale &&
    fontStyle.font === defaults.fontStyle.font &&
    fontStyle.lineHeight === defaults.fontStyle.lineHeight &&
    fontStyle.weight === defaults.fontStyle.weight
  return {
    isDefault,
    textScale,
    fontStyle,
    previewTextScale,
    selectTextScale,
    selectFontStyle,
    reset
  }
}
