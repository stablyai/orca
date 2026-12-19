import { atom, Input, read, Select, set, Stack } from 'orca'

const ROLES = ['architect', 'worker', 'tester', 'coordinator', 'retro'] as const
const ALL = 'all'

const filter = atom<{ search: string; role: string }>({ search: '', role: ALL })

export type SessionMatcher = (name: string, role: string, ticketId: string | null) => boolean

export function useSessionMatcher(): SessionMatcher {
  const { search, role: selected } = read(filter)
  const query = search.trim().toLowerCase()
  return (name, role, ticketId) =>
    (selected === ALL || selected === role) &&
    `${name}\n${role}\n${ticketId ?? ''}`.toLowerCase().includes(query)
}

export function SessionFilterBar() {
  const current = read(filter)
  return (
    <Stack gap="xs">
      <Input
        label="Search sessions"
        labelHidden
        type="search"
        placeholder="Ticket ID, role or name"
        value={current.search}
        onChange={(search) => set(filter, { ...current, search })}
      />
      <Select
        label="Role"
        labelHidden
        value={current.role}
        options={[
          { value: ALL, label: 'All roles' },
          ...ROLES.map((role) => ({ value: role, label: role }))
        ]}
        onChange={(role) => set(filter, { ...current, role })}
      />
    </Stack>
  )
}
