import Svg, { Circle, Path } from 'react-native-svg'
import type { UiIcon } from './icon'

// The glyphs design-system components draw themselves, as Paper draws them: Hugeicons Stroke
// Rounded paths on the 24 grid, 1.5 stroke scaling with size.
type GlyphShape = string | { cx: number; cy: number; r: number }

function strokeGlyph(shapes: readonly GlyphShape[]): UiIcon {
  return function Glyph({ size = 24, color, strokeWidth = 1.5 }) {
    return (
      <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
        {shapes.map((shape) =>
          typeof shape === 'string' ? (
            <Path
              key={shape}
              d={shape}
              stroke={color}
              strokeWidth={strokeWidth}
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          ) : (
            <Circle
              key={`${shape.cx},${shape.cy},${shape.r}`}
              cx={shape.cx}
              cy={shape.cy}
              r={shape.r}
              stroke={color}
              strokeWidth={strokeWidth}
            />
          )
        )}
      </Svg>
    )
  }
}

const CIRCLE =
  'M22 12C22 6.477 17.523 2 12 2C6.477 2 2 6.477 2 12C2 17.523 6.477 22 12 22C17.523 22 22 17.523 22 12Z'

export const CheckGlyph = strokeGlyph(['M5 14L8.5 17.5L19 6.5'])
export const ChevronRightGlyph = strokeGlyph(['M9 6C9 6 15 10.419 15 12C15 13.581 9 18 9 18'])
export const ChevronLeftGlyph = strokeGlyph(['M15 6C15 6 9 10.419 9 12C9 13.581 15 18 15 18'])
export const ChevronDownGlyph = strokeGlyph(['M18 9C18 9 13.581 15 12 15C10.419 15 6 9 6 9'])
export const CloseGlyph = strokeGlyph(['M18.999 19L5 5.001', 'M19 5L5.001 18.999'])
export const PlusGlyph = strokeGlyph(['M12.001 4.001V20.001', 'M20.001 12.001L4.001 12.001'])
export const SearchGlyph = strokeGlyph([
  'M17 17L21 21',
  'M19 11C19 6.582 15.418 3 11 3C6.582 3 3 6.582 3 11C3 15.418 6.582 19 11 19C15.418 19 19 15.418 19 11Z'
])
// Cancel circle: the field clear button and the danger status icon.
export const ClearGlyph = strokeGlyph([
  CIRCLE,
  'M14.999 15L12 12M12 12L9 9M12 12L9.001 15M12 12L15 9'
])
export const AlertGlyph = ClearGlyph
export const SuccessGlyph = strokeGlyph([CIRCLE, 'M8 12.5L10.5 15L16 9'])
export const InfoGlyph = strokeGlyph([
  { cx: 12, cy: 12, r: 10 },
  'M12 16V12',
  'M12.125 8.25H12M12.25 8.25C12.25 8.112 12.138 8 12 8C11.862 8 11.75 8.112 11.75 8.25C11.75 8.388 11.862 8.5 12 8.5C12.138 8.5 12.25 8.388 12.25 8.25Z'
])
export const WarningGlyph = strokeGlyph([
  'M13.925 21H10.075C5.445 21 3.13 21 2.276 19.494C1.423 17.988 2.607 15.991 4.976 11.998L6.901 8.753C9.176 4.918 10.313 3 12 3C13.687 3 14.824 4.918 17.099 8.753L19.024 11.998C21.393 15.991 22.577 17.988 21.724 19.494C20.87 21 18.555 21 13.925 21Z',
  'M12 9V13',
  'M12.125 16.75H12M12.25 16.75C12.25 16.888 12.138 17 12 17C11.862 17 11.75 16.888 11.75 16.75C11.75 16.612 11.862 16.5 12 16.5C12.138 16.5 12.25 16.612 12.25 16.75Z'
])
export const UserGlyph = strokeGlyph([
  'M20 21C19.713 17.269 16.729 14.315 12.995 14.066L12 14C11.645 14.01 11.313 14.023 11.001 14.038C7.3 14.219 4.284 17.306 4 21',
  { cx: 12, cy: 7, r: 4 }
])
export const MoreGlyph = strokeGlyph([
  'M6.004 12.5V12M18.005 12.5V12M12.005 12.5V12M7.004 12.5C7.004 11.948 6.557 11.5 6.004 11.5C5.452 11.5 5.004 11.948 5.004 12.5C5.004 13.052 5.452 13.5 6.004 13.5C6.557 13.5 7.004 13.052 7.004 12.5ZM19.005 12.5C19.005 11.948 18.557 11.5 18.005 11.5C17.452 11.5 17.005 11.948 17.005 12.5C17.005 13.052 17.452 13.5 18.005 13.5C18.557 13.5 19.005 13.052 19.005 12.5ZM13.005 12.5C13.005 11.948 12.557 11.5 12.005 11.5C11.452 11.5 11.005 11.948 11.005 12.5C11.005 13.052 11.452 13.5 12.005 13.5C12.557 13.5 13.005 13.052 13.005 12.5Z'
])
