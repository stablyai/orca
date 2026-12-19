import { atom, plugin, read, set, Stack, Text } from 'orca'
import type { Machines } from './machines-protocol'

const machines = atom<Machines | null>(null)

// Q-153 replaces this stub with the machines list.
export function setup(): void {
  void plugin.request('machines', null).then((result) => set(machines, result))
}

export default function MachinesPanel() {
  const state = read(machines)
  return (
    <Stack>
      <Text>{state?.configured ? 'No machines to show yet' : 'The engine is not configured'}</Text>
    </Stack>
  )
}
