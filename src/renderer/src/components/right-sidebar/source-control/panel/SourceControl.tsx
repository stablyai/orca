import React from 'react'
import { SourceControlPanel } from './panel'

function SourceControlInner(): React.JSX.Element {
  return <SourceControlPanel />
}
const SourceControl = React.memo(SourceControlInner)
export default SourceControl
