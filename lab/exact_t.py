"""Exact one-sided 95% ends for a mean; the t value is found from the integral of the density."""
import math, statistics as st


def t95(df):
    c = math.exp(math.lgamma((df + 1) / 2) - math.lgamma(df / 2)) / math.sqrt(df * math.pi)
    f = lambda x: c * (1 + x * x / df) ** (-(df + 1) / 2)
    def below(x, n=4000):
        h = x / n
        return 0.5 + h / 3 * (f(0) + f(x) + sum((4 if i % 2 else 2) * f(i * h) for i in range(1, n)))
    lo, hi = 0.0, 100.0
    for _ in range(50):
        mid = (lo + hi) / 2
        lo, hi = (mid, hi) if below(mid) < 0.95 else (lo, mid)
    return hi


def ends(d):
    w = t95(len(d) - 1) * st.stdev(d) / math.sqrt(len(d)) if len(d) > 1 else math.inf
    return st.mean(d), st.mean(d) - w, st.mean(d) + w


for df, want in ((3, 2.3534), (7, 1.8946), (15, 1.7531)):
    assert abs(t95(df) - want) < 1e-3, (df, t95(df))
