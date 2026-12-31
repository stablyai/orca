"""units.py <set> <jobs> <index>: this job's share of the seed runs, one JSON line each; `jobs` = 0 prints the totals."""
import json
import sys

LABS = {"qp": 0.045, "x": 0.02, "q": 0.06, "v3": 0.09, "chain2": 0.014, "clip": 0.05, "clips": 0.05, "win": 0.03, "short": 0.012, "shortm": 0.012, "edge": 0.05, "real": 0.04, "name": 60, "escape": 60}
units = []


def add(tree, name, lab, start, runs, **env):
    slow = 4 if env.get("CAPS") and lab in ("x", "q") else 1
    units.append(dict(tree=tree, name=name, lab=lab, start=start, runs=runs, env=env, cost=10 + runs * LABS[lab] * slow))


def split(tree, name, lab, start, each, parts, first=1, **env):
    for i in range(parts):
        add(tree, f"{name}{first + i}", lab, start + i * each, each, **env)


def query_sets(trees, tag, start, each=625, parts=8):
    for tree, letter in trees:
        split(tree, f"o{tag}o{letter}", "qp", start, each, parts, SETTLE="1", XW="once")
        split(tree, f"o{tag}n{letter}", "qp", start, each, parts, SETTLE="1")


def tiny(trees, tag, start):
    for tree, letter in trees:
        for i in range(4):
            add(tree, f"{tag}{letter}{i}", "q", start + i * 500, 500, SETTLE="1")
            add(tree, f"{tag}{letter}c{i}", "q", start + 500000 + i * 500, 125, SETTLE="1", CAPS="1")


def viewers(trees, tag, start):
    for tree, letter in trees:
        for i, delay in enumerate(("0", "200", "2000")):
            split(tree, f"v3{tag}{delay}{letter}", "v3", start + i * 1000, 250, 4, SETTLE="1", DELAY=delay)
        split(tree, f"v3{tag}w{letter}", "v3", start + 3000, 150, 4, SETTLE="1", DELAY="200", WQ="1")


def general(trees, tag, start, small, half=3250):
    for tree, letter in trees:
        add(tree, f"{tag}{letter}n1", "x", start, half, SETTLE="1")
        add(tree, f"{tag}{letter}n2", "x", start + half, half, SETTLE="1")
        add(tree, f"{tag}{letter}c", "x", small, 1500, SETTLE="1", CAPS="1")


def strings(start, near):
    split("ours", "sha", "short", start, 4000, 2)
    split("ours", "shb", "short", start, 4000, 2, WQ="1")
    split("ours", "shs", "short", start, 3000, 2, WQ="sig")
    split("main", "shm", "shortm", start, 4000, 2)
    for tree, letter in (("main", "m"), ("ours", "o")):
        split(tree, f"e{letter}", "edge", near, 500, 4, first=0, SETTLE="1")


OURS, BOTH = [("ours", "o")], [("main", "m"), ("ours", "o")]
which = sys.argv[1]
if which == "try":
    for shard in range(1, 5):
        add("main", f"escape{shard}-main", "escape", 1, 1, SETTLE="1", SHARD=str(shard))
if which in ("name", "merged"):
    # A fixed list of cases, the same in all four pairs of app and server; no random generator.
    for tree in ("main", "ours", "newapp", "oldapp"):
        old = {"OLDAPP": "1"} if tree == "oldapp" else {}
        add(tree, f"name-{tree}", "name", 1, 1, SETTLE="1", **old)
        for shard in range(1, 29):
            add(tree, f"escape{shard}-{tree}", "escape", 1, 1, SETTLE="1", SHARD=str(shard), **old)
if which in ("name", "try"):
    pass
elif which in ("used", "merged"):
    query_sets(OURS, "A1", 1, 375)
    query_sets(OURS, "A7", 720001, 250)
    query_sets(OURS, "A8", 840001)
    query_sets(BOTH, "A9", 940001)
    general(OURS, "g0", 1, 1, 1500)
    for tag, start in (("g5", 500001), ("g6", 600001), ("g8", 800001)):
        general(OURS, tag, start, start + 10000)
    general(BOTH, "g9", 900001, 910001)
    tiny(OURS, "t8", 820001)
    tiny(BOTH, "t9", 920001)
    viewers(OURS, "R", 830001)
    viewers(BOTH, "S", 930001)
    for i, (start, runs) in enumerate(((1, 8000), (20001, 4000), (30001, 4000), (50001, 6000), (60001, 4000), (70001, 4000), (90001, 4000), (100001, 4000))):
        add("ours", f"n{i + 1}", "chain2", start, runs)
    for lab in ("clip", "clips"):
        add("main", f"{lab}m", lab, 300001, 400, DUMP="1")
        add("ours", f"{lab}n", lab, 300001, 400, DUMP="1")
    small = dict(SETTLE="1", SMALLWIN="400", DUMP="1")
    for start, runs in ((1, 2000), (2001, 2000), (40001, 3000)):
        add("main", f"wm{start}", "win", start, runs, **small)
        add("newapp", f"wo{start}", "win", start, runs, **small)
    add("oldapp", "woldapp", "win", 1, 1000, OLDAPP="1", **small)
    split("main", "oam", "qp", 1, 250, 4, SETTLE="1")
    split("oldapp", "oao", "qp", 1, 250, 4, SETTLE="1", OLDAPP="1")
    strings(1, 5001)
elif which == "trial":
    # Used seeds that ran on another machine before: every line must come out the same.
    split("main", "oS5om", "qp", 940001, 625, 2, SETTLE="1", XW="once")
    add("main", "s5mc", "x", 910001, 1500, SETTLE="1", CAPS="1")
    add("main", "s5m0", "q", 920001, 500, SETTLE="1")
    split("main", "v3Q200m", "v3", 931001, 250, 1, SETTLE="1", DELAY="200")
    add("oldapp", "oao0", "qp", 1, 250, SETTLE="1", OLDAPP="1")
    add("newapp", "wo2001", "win", 2001, 300, SETTLE="1", SMALLWIN="400")
    add("ours", "sha1", "short", 1, 1500)
    add("main", "shm1", "shortm", 1, 1500)
    add("ours", "eo0", "edge", 5001, 200, SETTLE="1")
    add("ours", "clipn", "clip", 300001, 100, DUMP="1")
    add("ours", "n1", "chain2", 1, 1000)
elif which == "set6":
    general(BOTH, "s6", 1600001, 1610001)
    tiny(BOTH, "s6", 1620001)
    viewers(BOTH, "Y", 1630001)
    query_sets(BOTH, "S6", 1640001)
    strings(1650001, 1660001)
elif which == "statuspart":
    # Main against main plus one fix; not a counted set. Where main keeps output back, once with the real reveal marker and once as before.
    general(BOTH, "p", 1700001, 1710001)
    viewers(BOTH, "P", 1730001)
    query_sets(BOTH, "P1", 1740001)
    query_sets(BOTH, "P2", 1750001)
    tiny(BOTH, "p", 1720001)
    for tree, letter in BOTH:
        split(tree, f"e{letter}", "edge", 1760001, 500, 4, first=0, SETTLE="1")
    units += [{**u, "name": f"{u['name']}k", "env": {**u["env"], "MARKER": "1"}} for u in units if u["lab"] in ("q", "qp", "edge")]
elif which in ("real1", "real2"):
    # Not counted: main of set 6 against the frozen pair, with the product's own delivery in place of the lab's. See real-delivery.txt.
    for tree, letter in BOTH:
        for tag, env in (("", {}), ("n", {"NOEXIT": "1"})):
            split(tree, f"l{tag}o{letter}", "real", 1870001, 625, 8, ONLY="local", XW="once", SETTLE="1", **env)
            split(tree, f"l{tag}n{letter}", "real", 1870001, 625, 8, ONLY="local", SETTLE="1", **env)
        split(tree, f"lc{letter}", "real", 1880001, 250, 4, ONLY="local", CAPS="1", SETTLE="1")
        split(tree, f"rno{letter}", "real", 1890001, 625, 8, ONLY="remote", XW="once", SETTLE="1")
        split(tree, f"rnn{letter}", "real", 1890001, 625, 8, ONLY="remote", SETTLE="1")
        split(tree, f"e{letter}", "edge", 1860001, 500, 4, first=0, SETTLE="1", MARKER="1")
    general(BOTH, "p", 1800001, 1810001)
    viewers(BOTH, "P", 1830001)
    query_sets(BOTH, "P", 1840001)
    tiny(BOTH, "p", 1820001)
    for unit in units:
        if unit["lab"] in ("q", "qp"):
            unit["env"]["MARKER"] = "1"
    if which == "real2":
        # The seeds of real1 again, and as many new ones.
        units += [{**u, "name": f"{u['name']}f", "start": u["start"] + 1000000} for u in units]
elif which == "round3":
    # Not counted. The fix for main alone against its base, and a small version of the pair against main of set 6.
    pair = [("base", "m"), ("fix", "o")]
    for tag, move in (("", 0), ("f", 2000000)):
        general(pair, f"a{tag}", 1700001 + move, 1710001 + move)
        viewers(pair, f"A{tag}", 1730001 + move)
        query_sets(pair, f"A1{tag}", 1740001 + move)
        query_sets(pair, f"A2{tag}", 1750001 + move)
        tiny(pair, f"a{tag}", 1720001 + move)
        for tree, letter in pair:
            split(tree, f"ae{tag}{letter}", "edge", 1760001 + move, 500, 4, first=0, SETTLE="1")
            for end, env in (("", {}), ("n", {"NOEXIT": "1"})):
                split(tree, f"al{end}{tag}O{letter}", "real", 1870001 + move, 625, 8, ONLY="local", XW="once", SETTLE="1", **env)
                split(tree, f"al{end}{tag}N{letter}", "real", 1870001 + move, 625, 8, ONLY="local", SETTLE="1", **env)
            split(tree, f"alc{tag}{letter}", "real", 1880001 + move, 250, 4, ONLY="local", CAPS="1", SETTLE="1")
    for unit in units:
        if unit["lab"] in ("q", "qp", "edge"):
            unit["env"]["MARKER"] = "1"
    first = len(units)
    pair = [("main", "m"), ("small", "o")]
    for tree, letter in pair:
        for end, env in (("", {}), ("n", {"NOEXIT": "1"})):
            split(tree, f"br{end}{letter}", "real", 1890001, 625, 8, ONLY="remote", SETTLE="1", **env)
            split(tree, f"bl{end}{letter}", "real", 1870001, 625, 8, ONLY="local", SETTLE="1", **env)
            split(tree, f"bq{end}{letter}", "qp", 1840001, 625, 8, SETTLE="1", MARKER="1", **env)
            split(tree, f"bt{end}{letter}", "q", 2320001, 125, 4, SETTLE="1", MARKER="1", CAPS="1", **env)
        split(tree, f"be{letter}", "edge", 1860001, 500, 4, first=0, SETTLE="1", MARKER="1")
    general(pair, "b", 1800001, 1810001)
    viewers(pair, "B", 1830001)
elif which == "round4":
    # Not counted. Two smaller parts: the guard alone against its base, and the app's part of the small version against main of set 6.
    pair = [("base", "m"), ("guard", "o")]
    for tag, move in (("", 0), ("f", 2000000), ("g", 4000000)):
        general(pair, f"a{tag}", 1700001 + move, 1710001 + move)
        viewers(pair, f"A{tag}", 1730001 + move)
        query_sets(pair, f"A1{tag}", 1740001 + move)
        query_sets(pair, f"A2{tag}", 1750001 + move)
        tiny(pair, f"a{tag}", 1720001 + move)
        for tree, letter in pair:
            split(tree, f"ae{tag}{letter}", "edge", 1760001 + move, 500, 4, first=0, SETTLE="1")
            for end, env in (("", {}), ("n", {"NOEXIT": "1"})):
                split(tree, f"al{end}{tag}O{letter}", "real", 1870001 + move, 625, 8, ONLY="local", XW="once", SETTLE="1", **env)
                split(tree, f"al{end}{tag}N{letter}", "real", 1870001 + move, 625, 8, ONLY="local", SETTLE="1", **env)
            split(tree, f"alc{tag}{letter}", "real", 1880001 + move, 250, 4, ONLY="local", CAPS="1", SETTLE="1")
    pair = [("main", "m"), ("app", "o")]
    for tag, move in (("", 0), ("g", 4000000)):
        for tree, letter in pair:
            for end, env in (("", {}), ("n", {"NOEXIT": "1"})):
                split(tree, f"br{end}{tag}{letter}", "real", 1890001 + move, 625, 8, ONLY="remote", SETTLE="1", **env)
                split(tree, f"bl{end}{tag}{letter}", "real", 1870001 + move, 625, 8, ONLY="local", SETTLE="1", **env)
                split(tree, f"bq{end}{tag}{letter}", "qp", 1840001 + move, 625, 8, SETTLE="1", **env)
                split(tree, f"bt{end}{tag}{letter}", "q", 2320001 + move, 125, 4, SETTLE="1", CAPS="1", **env)
            split(tree, f"be{tag}{letter}", "edge", 1860001 + move, 500, 4, first=0, SETTLE="1")
        general(pair, f"b{tag}", 1800001 + move, 1810001 + move)
        viewers(pair, f"B{tag}", 1830001 + move)
    for unit in units:
        if unit["lab"] in ("q", "qp", "edge"):
            unit["env"]["MARKER"] = "1"
else:
    sys.exit("unknown set")
names = [u["name"] for u in units]
assert len(set(names)) == len(names), "two runs with one name"
jobs, index = int(sys.argv[2]), int(sys.argv[3]) if len(sys.argv) > 3 else 0
if jobs == 0:
    print(len(units), "runs", sum(u["runs"] for u in units), "seeds, about", round(sum(u["cost"] for u in units) / 60), "minutes of one core")
else:
    shares = [[0, []] for _ in range(jobs)]
    for unit in sorted(units, key=lambda u: -u["cost"]):
        share = min(shares, key=lambda s: s[0])
        share[0] += unit["cost"]
        share[1].append(unit)
    for unit in shares[index][1]:
        print(json.dumps(unit))
