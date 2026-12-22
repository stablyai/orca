# Goals and milestones

A **goal** is a measurable target with a budget and a deadline. A **milestone** is a step inside a
goal. You link tickets to milestones to see progress and cost.

- A goal has a title, a metric name, a target, a current value, a budget in dollars and a deadline.
- A ticket belongs to at most one milestone. Linking it again moves it.
- Progress counts linked tickets that are done. Cancelled tickets do not count.
- A goal is **Off track** when the current value is behind the share of time already passed, or
  when spending is ahead of it. With a budget of 0, any spending counts.
  Spending holds only known costs: see [session usage](./ENGINE-SETUP.md#tokens-and-cost-per-agent-session).

## Who can do what

Only an owner or admin can create or change goals, and agents cannot. A cloud runner cannot read
them.

Member database logins can read goals. Only an owner or admin member's login can change them.

## Create a goal

You can create and update goals in the factory **Goals** panel (see below). There is no MCP tool, and
the CLI only lists them (see below); to script changes, call the engine API. This helper uses the token file from [Engine setup](./ENGINE-SETUP.md):

```sh
rpc() {
  printf 'authorization: Bearer %s\n' "$(cat "$HOME/.quibo-engine-token")" |
    curl -s http://127.0.0.1:7741/rpc -H @- -H 'x-quibo-protocol: 1' -d "$1"
}

rpc '{"method":"goals.create","args":[{"title":"Faster onboarding","metric":"users onboarded",
  "target":100,"budget":50,"deadline":"2030-01-31T00:00:00Z"}]}'
rpc '{"method":"goals.addMilestone","args":[{"goalId":"GOAL_ID","title":"Write the guide"}]}'
rpc '{"method":"goals.link","args":["MILESTONE_ID","TICKET_ID"]}'
rpc '{"method":"goals.measure","args":["GOAL_ID",25]}'
rpc '{"method":"goals.list","args":[]}'
```

Take the ids from the `result` of each call. `goals.measure` sets the current value; it does not
add to it. `goals.setClosed` with `["GOAL_ID",true]` closes a goal, and `false` reopens it. There is
no operation to edit or delete a goal or milestone.

## List goals from the CLI

The read-only `goals` command prints each goal with its open or closed state, metric, progress,
spending and deadline, followed by its milestones and their linked tickets. It connects like the
other commands in [Engine setup](./ENGINE-SETUP.md#3-use-it).

## See goals in the app

Open the factory **Goals** panel. It needs the engine URL and token file in the plugin settings.
It shows each goal's progress, spending, deadline and milestones, with an **On track** or
**Off track** label. Use **Refresh** to reload.

Owners and admins can also create a goal, update its value, add milestones and link tickets to them.
Close a goal when it is finished or dropped: it stays in the list, after the open ones, and is no
longer off track, so it leaves **Needs Omar**. **Reopen goal** undoes this. Goals and milestones
cannot be edited or deleted.
