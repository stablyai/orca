import type { ViewProps } from 'react-native'

export type ReadFirstProps = ViewProps & {
  /** The next one that can take its place looks the same. */
  alike?: boolean
  /** A message box's Send: it moves only with the keyboard and what is typed. */
  inBox?: boolean
}
