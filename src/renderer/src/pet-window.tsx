import './components/pet/window/pet-window.css'
import { createRoot } from 'react-dom/client'
import { ignoreAnimationIterationEvents } from './app-shell/startup/ignore-animation-iteration-events'
import { PetWindowRoot } from './components/pet/window/PetWindowRoot'

const root = document.getElementById('root')
if (!root) {
  throw new Error('Pet window root element not found.')
}
ignoreAnimationIterationEvents()
createRoot(root).render(<PetWindowRoot />)
