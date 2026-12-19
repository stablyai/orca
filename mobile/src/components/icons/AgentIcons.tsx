import providerMarks from '../../../../src/shared/agent-icons/provider-marks.json'
import { useId } from 'react'
import Svg, { Defs, LinearGradient, Path, Stop } from 'react-native-svg'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'

// Use desktop status-bar SVG paths to keep Claude/Codex branding identical.

export function ClaudeIcon({ size = 16 }: { size?: number }) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24">
      <Path d={providerMarks.claude.path} fill="#D97757" fillRule="nonzero" />
    </Svg>
  )
}

export function OpenAIIcon({ size = 16, color }: { size?: number; color?: string }) {
  const colors = useMobileColors()
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24">
      <Path d={providerMarks.codex.path} fill={color ?? colors.textPrimary} fillRule="evenodd" />
    </Svg>
  )
}

// Desktop status-bar mark; the frame's even-odd hole keeps the dark square visible.
export function OpenCodeGoIcon({ size = 16 }: { size?: number }) {
  return (
    <Svg width={size} height={size} viewBox="-30 0 300 300">
      <Path d="M180 240H60V120H180V240Z" fill="#4B4646" />
      <Path d="M180 60H60V240H180V60ZM240 300H0V0H240V300Z" fill="#F1ECEC" fillRule="evenodd" />
    </Svg>
  )
}

export function MiniMaxIcon({ size = 16 }: { size?: number }) {
  const gradientId = `miniMaxGradient-${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`
  return (
    <Svg width={size} height={size} viewBox="0 -2.9143 36.9143 36.9143">
      <Defs>
        <LinearGradient
          id={gradientId}
          x1="0"
          y1="15.5"
          x2="36.9143"
          y2="15.5"
          gradientUnits="userSpaceOnUse"
        >
          <Stop offset="0" stopColor="#E21680" />
          <Stop offset="1" stopColor="#FF633A" />
        </LinearGradient>
      </Defs>
      <Path
        d="M17.58 3.08C17.58 2.35 16.99 1.76 16.26 1.76C15.53 1.76 14.94 2.35 14.94 3.08V25.03C14.94 26.73 13.56 28.12 11.86 28.12C10.17 28.12 8.79 26.73 8.79 25.03V10.95C8.79 10.22 8.2 9.63 7.47 9.63C6.74 9.63 6.15 10.22 6.15 10.95V16.92C6.15 18.62 4.77 20 3.07 20C1.38 20 0 18.62 0 16.92V14.76C0 14.27 .39 13.88 .88 13.88C1.36 13.88 1.75 14.27 1.75 14.76V16.92C1.75 17.65 2.35 18.24 3.07 18.24C3.8 18.24 4.4 17.65 4.4 16.92V10.95C4.4 9.25 5.77 7.87 7.47 7.87C9.16 7.87 10.54 9.25 10.54 10.95V25.03C10.54 25.77 11.14 26.36 11.86 26.36C12.59 26.36 13.19 25.76 13.19 25.03V16.42V3.08C13.19 1.38 14.56 0 16.26 0C17.95 0 19.33 1.38 19.33 3.08V21.26C19.33 21.75 18.94 22.14 18.46 22.14C17.97 22.14 17.58 21.75 17.58 21.26V3.08ZM33.84 7.87C32.15 7.87 30.77 9.25 30.77 10.95V22.72C30.77 23.45 30.17 24.04 29.45 24.04C28.72 24.04 28.12 23.45 28.12 22.72V3.08C28.12 1.38 26.75 0 25.05 0C23.36 0 21.98 1.38 21.98 3.08V28C21.98 28.74 21.38 29.33 20.66 29.33C19.93 29.33 19.33 28.73 19.33 28V24.92C19.33 24.43 18.94 24.04 18.46 24.04C17.97 24.04 17.58 24.43 17.58 24.92V28C17.58 29.7 18.96 31.09 20.66 31.09C22.35 31.09 23.73 29.7 23.73 28V3.08C23.73 2.35 24.32 1.76 25.05 1.76C25.78 1.76 26.37 2.35 26.37 3.08V22.72C26.37 24.41 27.75 25.8 29.45 25.8C31.14 25.8 32.52 24.41 32.52 22.72V10.95C32.52 10.22 33.11 9.63 33.84 9.63C34.57 9.63 35.16 10.22 35.16 10.95V21.26C35.16 21.75 35.55 22.14 36.04 22.14C36.52 22.14 36.91 21.75 36.91 21.26V10.95C36.91 9.25 35.54 7.87 33.84 7.87Z"
        fill={`url(#${gradientId})`}
      />
    </Svg>
  )
}
