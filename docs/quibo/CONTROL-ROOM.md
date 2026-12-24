# Control room guide

The control room is the main Quibo window. It shows what your agents are doing, what waits for you,
and how your computers are doing. To install Quibo first, see [Install](INSTALL.md).

The screenshots use invented data.

![Home, with the org rail on the left and the status bar at the bottom](images/control-room-home.png)

## The window

| Area                | What it does                                                                                                                                                                         |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Top bar             | Search with **Jump to…** or `Cmd+K` (`Ctrl+K` on Windows and Linux), and the [bell](#bell).                                                                                          |
| Org rail (far left) | One tile per organisation. An amber number means that many items need you, and – means that it could not be read. **+** adds an organisation; the menu at the bottom opens Settings. |
| Sidebar             | The screens of the organisation. Hide or show it with `Cmd+B` (`Ctrl+B`).                                                                                                            |
| Status bar (bottom) | Short live facts, and the [computer list](#switch-computer). Click one to open its screen.                                                                                           |

Data refreshes about every 10 seconds, and more slowly when the window is not in focus. **Refresh**
updates it now.

## Screens

### Home

A summary of the selected organisation:

- **Needs you**: up to three items. **Approve** here, or **Review** to open the full list.
- **Agents running**: up to three tickets that agents hold, working ones first. When no agent works, it lists
  the waiting ones, then your open sessions. See [Agents that wait](#agents-that-wait).
- **Sprint tasks**: ticket counts by status.
- **Recent automations**: scheduled jobs on this computer.
- **Machine health**: see [Health card](#health-card).

### Bell

The bell in the top bar counts what needs attention, and lists it in up to three groups:

- **Approvals and questions**: the same tickets as [Needs you](#needs-you). Click one to open it there.
- **Waiting agents**: agents that hold a ticket and wait. Click one to open its terminal, or its Pipeline row.
- **Failed CI**: open pull requests with failed checks. Click one to open its Pipeline row.

A ticket is listed once, in the first group that fits. When a computer could not be read, the bell says so.

### Needs you

Everything that waits for a person. Open it with **See all** in the bell, or from Home.

![Needs you, with one approval and one ticket for its owner](images/control-room-needs-you.png)

- **Approve** or **Reject** answers an approval. A rejected ticket comes back here for its owner.
- **Resume** starts a ticket that stopped for its owner. Fix the cause first.
- **Review** or **View spec** shows the ticket text.

### Tasks

All tickets of the organisation, with a preview on the right.

![Tasks, grouped by status](images/control-room-tasks.png)

On wide windows **Stage** shows where the ticket is, and **Agents** shows the role working on it now
or the computer it last ran on.

**Internal** groups the tickets kept for a standing agent. They are never sent to Notion. To add one,
press **New ticket**, choose **Internal** and pick Lead, Architect or Security; only agents that
run in this organisation are offered. The choice records who the ticket is for: it does not tell or
start the agent, and the ticket waits for Launch like any other. Internal tickets need a Quibo Engine
with this feature on the computer that runs the organisation.

Filter with the tabs and status buttons, or press `/` to search by title or number (`T-101`). Use `j`
and `k` to move. This screen is for reading: it has no buttons to create or launch a ticket. Tickets
come from the engine. An organisation with its own Notion connection also shows its Notion
tasks ([set up](NOTION-TASKS.md#one-connection-per-organisation)).

### Agents

![Agents, with one ticket open](images/control-room-agents.png)

- **Your agents**: your bots, on every computer. Click one to open its chat. **Memory** shows and edits
  its `MEMORY.md` on the computer it runs on. **New bot** makes one.
- **Working on tickets**: each ticket that has an agent, waiting ones first. Click a ticket to see its
  agents: session, repository, computer, **Local** or **Cloud**, and status. **Open terminal** opens a
  local session. **Open** and **Teleport** act on a cloud session.
- **Without a ticket**: every other open session. Shown only when there is one.
- **Computers**: every computer, also the ones that are offline. Click one, or one of its
  organisations, to see its agents.

An open session or chat fills the screen, with its ticket on the right on wide windows. **All agents**
goes back to the lists.

**New session** adds a project to work in. **Open terminal** on Home opens this screen. It does not
connect you to an agent on another computer; for that, see [Remote runners](REMOTE-RUNNERS.md).

### Factory

One screen for the selected organisation and computer, called **Pipeline** in the sidebar. It has two lists:

- **Board**: all tickets, by phase. **Age** counts from when the ticket was created.
- **Runs**: only tickets that an agent of the engine holds now, with who took them and where. **Run age**
  counts from then. A cloud session that the engine did not start is not a run.

Both show phase, PR, CI and review. **Local** or **Cloud** shows where the agent runs. **Waiting** means the
agent still holds the ticket and waits for you. PR and CI come from the open workspace, else from the engine,
else from a recorded cloud session (PR only). Review needs an open workspace. **Not known** means there is no
data; an engine from before these facts shows more of them.

With the keyboard, `↑` and `↓` move between tickets, also from the search field. `Enter` or `Space` opens one
and `Esc` closes it.

The row links to what is known, and shows nothing for the rest. Only `https` links open, in your browser:

| Link                      | Comes from                                                                                                                                                                         |
| ------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Card                      | The issue linked to the open workspace, else the link given when the ticket was created, else a line of its text such as `Card: <link>`, `Source: <link>` or `Notion page: <link>` |
| Spec                      | A line of the ticket's text such as `Spec: <link or file>` or `Design: <link or file>`, or a link called Spec. Several different ones show nothing                                 |
| Branch                    | The open workspace, the cloud session or the engine. It links while the PR is open                                                                                                 |
| PR, CI run                | The open workspace, else the engine, else the cloud session (PR only)                                                                                                              |
| Preview                   | The engine: where GitHub says the last commit of the open PR is deployed                                                                                                           |
| Terminal or Cloud session | The open workspace, and the recorded cloud session                                                                                                                                 |

A spec file such as `docs/specs/cart.md` opens on GitHub, on the PR's branch while it is open and on the
default branch after. It needs a known repository, from the PR or cloud session. The file is not checked
to exist.

Click a ticket to open it beside the list. **Changes** shows what its branch or PR does, in three diagrams:

- **Files by area** comes from the diff, without an agent. An open workspace is compared first, else the PR.
- **Changed flow** and **Before and after** are written by the agent chosen for pull request text in
  Settings. It starts only when you press **Make diagrams**. Check them against the code.
- The page names the commit the diagrams describe, and says when the branch has moved since.
- **Post to _owner/repo #number_** puts the diagrams in one PR comment, and updates it next time. Only
  PRs on github.com.
- A workspace on an SSH host is compared through its PR only.

In **Tasks**, the **Changes** button of a ticket opens the same page.

**Costs** shows the tokens and cost of agent sessions, for this week, the last 4 weeks or all time, by
ticket, agent, model or week. Click a ticket to find it in **Board**.

- Costs are US dollars at API list prices, not what a subscription charges.
- **Unknown** counts sessions whose usage or price is missing. The numbers leave that part out.
- **Needs a newer version** means the engine, or Quibo on that computer, cannot report costs yet.
- Claude limits show the account in use on each computer, when Quibo knows them.

**Self-evals** shows how done tickets turned out, by week, agent, model or ticket. There is no overall
score. Cancelled tickets are left out.

| Measure                | How it is worked out                                                                           |
| ---------------------- | ---------------------------------------------------------------------------------------------- |
| **CI first pass**      | Tickets whose first finished CI run passed / tickets where that is known                       |
| **Review rounds**      | Average number of pull request versions that someone other than its author reviewed            |
| **Reverted**           | Tickets reverted / merged tickets                                                              |
| **Cost**               | Average of the tickets' recorded sessions. A ticket with a session of unknown cost is left out |
| **Start to merge**     | Average time from the first agent taking the ticket to the merge                               |
| **Follows the ticket** | Average score of the tickets an agent evaluated. See below                                     |

- **Covers 8 of 10** means 2 tickets are left out because the fact is not known. It is never counted as 0.
- A first CI run that a newer push cancelled is skipped, even if a job had already failed. The real share
  may be lower.
- Only reverts made with GitHub's **Revert** button are seen.
- A ticket counts in the week it was last set to done. One that several agents or models worked on counts
  in full under each.

**Follows the ticket** needs an agent, so it costs money and is off until you start it. Group by **Ticket**,
open a ticket in the last column and press **Evaluate**. The agent compares the ticket and its comments with
the merged pull request and lists each requirement it finds as met, partly, not met or cannot tell.

- **Score**: worked out by code, never by the agent. Met counts 1, partly 0.5 and not met 0, then the average.
  "Cannot tell" is left out of the score and shown.
- **Evaluate again** replaces the result, once the new one is there.
- **Over budget** means the engine's evaluation budget, or a full budget for a cloud machine, refused it. The
  limits, and how to evaluate newly done tickets automatically, are in
  [ENGINE-SETUP.md](ENGINE-SETUP.md#evaluate-done-tickets).
- **Partial evaluation** means the ticket or its diff was too long, so the agent saw only a part.
- A ticket that Quibo knows no merged pull request of cannot be evaluated.
- The agent can be wrong. Read its evidence before you act on a score.

**Health** shows whether the factory can work. Problems come first, each with what to do. Below them:

- **Computers**: connection, when the engine last saw it, agent slots, memory, disk and load. Agents that
  wait for you use no slot, so they are counted apart. The list also has computers that only the engine
  knows.
- **Queue**: waiting tickets, oldest first, and why each one waits: no free slot, a computer that cannot take
  it, budget or approval.
- **Repeated failures**: tickets that failed more than once in the last 7 days, with the last error. A
  question to you, a rejected step, a usage limit or a used-up budget does not count. Click a ticket to find
  it in **Pipeline**.

**Not known** means the data is missing, not that all is well. Health only reads; it changes nothing.
Failures are read when you open the tab or press **Refresh**.

### Automations

Jobs that run on a schedule. Press **New Automation** or start from a template. **Runs** shows past runs.

![Automations, with templates](images/control-room-automations.png)

### Apps

One card per repository of the organisation, with its description and open pull requests from GitHub.
They are read with the GitHub login (`gh`) of the computer that has the repository.

### Organisation menu

Click the organisation's name at the top of the sidebar. The chip below it, such as **3/4 machines online**,
opens **Remote hosts**. **Invite people** is there for owners and admins. It adds the person and shows a
sign-in line for the central database once, for you to send. See
[Engine setup](ENGINE-SETUP.md).

### Settings

Open it from the menu at the bottom of the org rail, from the organisation menu, or with `Cmd+,`
(`Ctrl+,`). It opens as a window over the current screen. Close it with **X**, `Esc` or a click
outside. If you have unsaved changes, it asks first.

The switch at the top has two sides. The first has the name of the organisation:

- **Overview**: its engine, who you are signed in as, and **Sign out of this organisation**, which is
  also in the menu at the bottom of the org rail. It removes only the connection saved on this
  computer. The token file, the engine, your other organisations and your other computers stay.
  Apps on this computer stop getting its [secrets](ORGANISATION-SECRETS.md), which stay sealed here
  and come back after signing in again.
- **Integrations**, **Remote hosts** and **Budgets**: what this organisation uses now.
- **Workflows** and **Members & roles**: read-only. You see them only if the engine sends them.

**App settings** has the settings of the app on this computer:

- **Plugins > Quibo Factory**: the organisations and their engines.
- **AI Provider Accounts**: agent accounts and usage limits.
- **Remote hosts**: other computers. It has two lists:
  - **Remote Quibo servers**: computers that run Quibo. These appear in the computer list.
  - **SSH hosts**: machines used over SSH. These do not appear in that list.

![Settings, Remote hosts](images/control-room-remote-servers.png)

### All Machines

With a paired computer, the app starts on **All Machines**. A computer you pick in the list stays
selected until you close the app. Everything on Home is of the selected organisation, from every
computer that has it. The health cards are of the computers: Home shows one for each, whichever
computer is selected. Click a card title to go to that computer.

![Home with All Machines selected](images/control-room-all-machines.png)

Home, **Needs you**, the bell, **Factory** and **Agents** combine computers. An item that two computers get
from the same engine is listed and counted once. Approve and Resume act on the computer the item came
from. **Health** also lists computers that do not answer. **Costs** and **Self-evals** show each computer on
its own, because computers that share a database list the same sessions and tickets. What you add in **Tasks**
or change in Settings goes to a computer that has the organisation, this one first. **New ticket** and
**Integrations** name it.

## Status bar and health

### Status bar

| Item                                                                          | Meaning                                                                                                                                                                                     | Click opens                |
| ----------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------- |
| **CPU 75% · RAM 40% free**                                                    | Resources of the selected computer; with **All Machines**, of the one with the least free RAM. Amber under 30% free. Hide it with **Resource usage** in Settings > Appearance > Status bar. | Resources of each computer |
| **40% 5h · 20% 7d**                                                           | Claude limits used by the account of that computer, for every organisation. An old reading says when it was made. Hidden when unknown.                                                      | AI Provider Accounts       |
| Computer name                                                                 | The selected computer, with its address when it is remote                                                                                                                                   | The computer list          |
| **Engine**, **Checking…**, **Engine offline**                                 | See below                                                                                                                                                                                   | Home, and refreshes        |
| **Notion synced**, **Notion connected**, **Checking Notion…**, **Notion off** | Whether this organisation has Notion, and whether its tasks were read in the last try (once a minute while the window is open)                                                              | Tasks                      |
| **2 agents**                                                                  | Same live count as the Agents badge                                                                                                                                                         | Agents                     |

### Health card

The card shows CPU, memory, disk, swap, uptime, the busiest processes and Claude limits. A bar turns
amber at 85%. **Worker slots: 2 / 5 in use** counts the agents that the engines of every organisation
run, and the 5 is the machine's cap. The line above it counts the agents of the selected organisation on
that computer. **Agents running** at the foot of the sidebar is the live count of the selected
organisation. It includes sessions that take no slot, such as the Lead.

The Claude limits are of the account in use on that computer. A limit that has reset since the last
reading shows as unknown, with the time of that reading.

![Health card while checking](images/control-room-checking.png)

- **Checking…**: Quibo has no answer yet. This is normal after you start the app or switch computer. `0%`
  or `—` here means "not known yet".
- **Engine online**: at least one organisation's engine answers. Another one may still be down.
- **Engine offline**: the check finished and no engine answered.

A computer that is offline or cannot be reached says so, without its last numbers.

### Agents that wait

An agent can keep its ticket while it waits for your answer or approval. The engine gives its slot to
another ticket, so the counts of running agents leave it out, and so does its open session. It shows as
**Waiting**, with its own count such as **2 waiting**. Sessions that belong to no ticket count as before.
A computer with an older Quibo sends one count for both; this app then works the two out from its tickets.

### Connection dots

The dot next to a computer shows the connection to it:

| Dot   | Meaning                    |
| ----- | -------------------------- |
| Green | Connected                  |
| Amber | Connecting or reconnecting |
| Grey  | Offline                    |

On the health card and in **Agents**, the dot is also green when an engine answers.

To check one organisation, select it and look under its name in the sidebar: **Engine offline** means
its engine does not answer.

## Common tasks

### Switch organisation

Click its tile in the org rail. Hover over a tile to see the full name, and `(offline)` if its engine
does not answer.

To add one on this computer, press **+** and choose **Add an organisation**. This opens the setup. On a
paired computer, do this in Quibo on that computer. **+** also has **Connect another computer**.

### Set up Quibo

The setup opens by itself the first time, when this computer has no organisation. It has six steps:
welcome, Claude account, organisation, code, tickets and a summary. You can skip any step.

- **Claude account**: the account belongs to the computer, so all its organisations share it.
- **Organisation**: connect an engine with its name, address and token file, or use one of a paired
  computer. Quibo cannot create an organisation here: [set up its engine](ENGINE-SETUP.md) first. The
  three details are saved together in the **Organisations** setting of **Settings > Plugins > Quibo
  Factory**. Quibo saves the path of the token file, never the token.
- **Code**: sign in to GitHub, then add repositories from the list. They are added to the computer.
- **Tickets**: connect the organisation's own Notion. Slack is not available yet.

If you close the setup, choose **+ > Continue setup** to go on where you left it. Typed details that you
did not save are lost.

### Switch computer

Click the computer name in the status bar and pick one. The list also shows each computer's CPU, RAM,
swap and disk, and warns when less than 30% of its RAM is free.

To add a computer:

1. On the other computer, open **Settings > Remote hosts** and press **Share**. Create an access link.
   Anyone with this link can run commands as you there, so keep it private.
2. On this computer, open the same page. Press **Add server > Paste access link**.

If the chosen computer does not answer, the organisations you see can come from this computer
instead. Check the dot.

### Launch a ticket

Creating a ticket never starts it. A new ticket shows **Waiting for Launch** in **Tasks**, wherever it
was created: in Tasks, with the command line or by an agent. Press **Launch** on it, or use the
[engine command line](INSTALL.md#14-set-up-the-command-line):

```sh
quibo-engine create "Fix the login page" --project "Sandbox" --body "What to do"
quibo-engine launch 12
```

Use the number that `create` prints, or do both with `quibo-engine create "..." --launch`.

To let agents start by themselves on every new ticket, turn on **Auto-start** in the organisation's
settings (owner or admin). Tickets already waiting for Launch keep waiting. A computer with
**Run agents** on then starts them, highest priority first, when it has room.

The ticket then shows under **Agents running** on Home. To restart a ticket that stopped for its
owner, press **Resume** in **Needs you**.

### Approve

1. Select the computer and the organisation.
2. Click the bell, pick the item, and press **Review** to read the ticket.
3. Press **Approve** or **Reject**.

No **Approve** button? The token in use belongs to a computer with **Run agents** on, and that token
cannot approve. Use a computer where it is off. See
[Approvals and Run agents](ENGINE-SETUP.md#approvals-and-run-agents).

### Find a stuck ticket

1. Look in the bell. Most stopped tickets wait there, with the reason.
2. Open **Tasks**, choose **In progress** and look at **Edited**. An old time is a hint, not proof: a
   long step can be quiet.
3. Open **Agents** and click the ticket. A running ticket should list an agent. If it does not, the
   engine does not say who has it.
4. **Waiting for Launch** means nobody launched it yet. If a ticket stays **Not started**, check that
   its engine is online and that a computer has
   **Run agents** on (`quibo-engine machines`). The engine may also be full.
5. Read its history: `quibo-engine show 12`. To watch it live: `quibo-engine follow 12`.
