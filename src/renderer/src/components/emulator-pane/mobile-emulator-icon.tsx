import { createLucideIcon } from 'lucide-react'

// A modern phone (thin bezel, Dynamic Island, side button) on lucide's grid, so it sizes and strokes like the other icons.
export const MobileEmulatorIcon = createLucideIcon('mobile-emulator', [
  ['rect', { x: '5.5', y: '2', width: '13', height: '20', rx: '3.5', key: 'body' }],
  [
    'rect',
    {
      x: '9.5',
      y: '4.4',
      width: '5',
      height: '2.4',
      rx: '1.2',
      fill: 'currentColor',
      stroke: 'none',
      key: 'island'
    }
  ],
  ['path', { d: 'M20.5 8v3', key: 'side-button' }]
])
